import type { Prisma } from '../../generated/prisma/client.js';
import { escapeLike } from '../../common/escape-like.js';
import { instantRange } from '../inventory/dto/stock.dto.js';
import { ACTOR_SELECT, WAREHOUSE_REF } from '../inventory/inventory-mappers.js';
import type { Tx } from '../inventory/inventory-tx.js';
import { addDays } from './domain/business-date.js';
import type { PurchaseOrdersQuery } from './dto/purchase-orders.dto.js';
import { purchaseOrderNotFound } from './purchases-errors.js';
import { dateOnlyValue } from './purchases-mappers.js';
import type { PurchaseOrderStatus } from './purchases.types.js';

/** Ventana de "por vencer" si `dueStatus=due_soon` llega sin `days`. */
export const DEFAULT_DUE_SOON_DAYS = 7;

/**
 * Regla cruzada de los filtros de vencimiento (design de compras §5.1):
 * mensaje del problema o `null`. Se rechaza en vez de ignorarse para que un
 * filtro mal armado se note.
 */
export function dueFilterProblem(
  query: Pick<PurchaseOrdersQuery, 'dueStatus' | 'asOf' | 'days'>,
): string | null {
  if (
    query.dueStatus === undefined &&
    (query.asOf !== undefined || query.days !== undefined)
  ) {
    return 'asOf y days requieren dueStatus';
  }
  if (query.days !== undefined && query.dueStatus !== 'due_soon') {
    return 'days solo aplica a due_soon';
  }
  return null;
}

/**
 * `where` del listado de órdenes (design de compras §5.8). `today` es la
 * fecha de negocio de hoy (`asOf` por defecto). Los filtros de vencimiento
 * son un `EXISTS` sobre las recepciones a crédito (`some`), sin mirar
 * `payment_status` (D13). Supone `dueFilterProblem(query) === null`.
 */
export function purchaseOrdersWhere(
  organizationId: string,
  query: PurchaseOrdersQuery,
  today: string,
): Prisma.PurchaseOrderWhereInput {
  const where: Prisma.PurchaseOrderWhereInput = {
    organizationId,
    ...(query.status && query.status.length > 0
      ? { status: { in: query.status } }
      : {}),
    ...(query.supplierId ? { supplierId: query.supplierId } : {}),
    ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
    ...(query.origin ? { origin: query.origin } : {}),
    // Los folios se guardan en mayúsculas: basta pasar la búsqueda a mayúsculas.
    ...(query.folio
      ? { folio: { startsWith: escapeLike(query.folio.toUpperCase()) } }
      : {}),
  };
  const createdAt = instantRange(query.from, query.to);
  if (createdAt) {
    where.createdAt = createdAt;
  }
  if (query.dueStatus) {
    const asOf = query.asOf ?? today;
    const dueDate =
      query.dueStatus === 'overdue'
        ? { lt: dateOnlyValue(asOf) }
        : {
            gte: dateOnlyValue(asOf),
            lte: dateOnlyValue(
              addDays(asOf, query.days ?? DEFAULT_DUE_SOON_DAYS),
            ),
          };
    where.receipts = { some: { paymentTerms: 'credit', dueDate } };
  }
  return where;
}

export const ORDER_SUMMARY_INCLUDE = {
  supplier: { select: { id: true, legalName: true, tradeName: true } },
  warehouse: WAREHOUSE_REF,
  branch: { select: { id: true, code: true, name: true } },
} as const;

/**
 * Detalle con el orden fijo de cada colección (design de compras §5.8):
 * `id` desempata eventos y recepciones con el mismo `created_at` (uuid v7
 * monótono), y los contactos van por `position` (NIT R4).
 */
export const ORDER_DETAIL_INCLUDE = {
  ...ORDER_SUMMARY_INCLUDE,
  supplier: {
    include: { contacts: { orderBy: { position: 'asc' } } },
  },
  createdBy: ACTOR_SELECT,
  authorizedBy: ACTOR_SELECT,
  closedBy: ACTOR_SELECT,
  cancelledBy: ACTOR_SELECT,
  items: {
    orderBy: { lineNumber: 'asc' },
    include: {
      variant: {
        select: { isActive: true, product: { select: { isActive: true } } },
      },
    },
  },
  events: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      createdBy: ACTOR_SELECT,
      goodsReceipt: { select: { id: true, folio: true } },
    },
  },
  receipts: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      items: { orderBy: { lineNumber: 'asc' } },
      createdBy: ACTOR_SELECT,
    },
  },
} as const satisfies Prisma.PurchaseOrderInclude;

/** Fila de la orden bloqueada (`FOR UPDATE`, nivel 1 del orden de bloqueos). */
export interface LockedPurchaseOrder {
  id: string;
  status: PurchaseOrderStatus;
  folio: string;
  version: number;
  supplier_id: string;
  warehouse_id: string;
  branch_id: string;
}

/** Orden `FOR UPDATE` de la organización; 404 `purchase_order_not_found` si no. */
export async function lockPurchaseOrder(
  tx: Tx,
  organizationId: string,
  id: string,
): Promise<LockedPurchaseOrder> {
  const rows = await tx.$queryRaw<LockedPurchaseOrder[]>`
    SELECT id, status::text AS status, folio, version, supplier_id, warehouse_id, branch_id
    FROM purchase_orders
    WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid
    FOR UPDATE`;
  if (rows.length === 0) {
    throw purchaseOrderNotFound();
  }
  return { ...rows[0], version: Number(rows[0].version) };
}
