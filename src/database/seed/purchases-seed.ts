import { Prisma } from '../../generated/prisma/client.js';
import { normalizeSearchText } from '../../modules/catalog/domain/search-text.js';
import { SequencesService } from '../../modules/catalog/sequences.service.js';
import { InventoryLedgerService } from '../../modules/inventory/inventory-ledger.service.js';
import {
  businessDate,
  dueDate,
} from '../../modules/purchases/domain/business-date.js';
import {
  formatPurchaseFolio,
  goodsReceiptSequenceCode,
  purchaseOrderSequenceCode,
} from '../../modules/purchases/domain/purchase-folio.js';
import { writeReceipt } from '../../modules/purchases/goods-receipt-writer.js';
import { validateDraft } from '../../modules/purchases/purchase-draft.js';
import { insertOrder } from '../../modules/purchases/purchase-order-writer.js';

type Tx = Prisma.TransactionClient;

/** Contacto de un proveedor de ejemplo (`position` = orden en la lista). */
export interface SampleSupplierContact {
  name: string;
  jobTitle: string | null;
  phone: string | null;
  email: string | null;
}

/** Proveedor de ejemplo; el RFC es la llave de idempotencia. */
export interface SampleSupplier {
  legalName: string;
  tradeName: string | null;
  rfc: string;
  phone: string | null;
  creditDays: number;
  contacts: readonly SampleSupplierContact[];
}

/** Proveedores de ejemplo de `demo` (design de compras §12). */
export const DEMO_SUPPLIERS: readonly SampleSupplier[] = [
  {
    legalName: 'Distribuidora del Centro, S.A. de C.V.',
    tradeName: 'Distribuidora del Centro',
    rfc: 'DCE010101AB1',
    phone: '5512345678',
    creditDays: 15,
    contacts: [
      {
        name: 'Jorge Ramírez',
        jobTitle: 'Ventas',
        phone: '5587654321',
        email: null,
      },
    ],
  },
];

/** Proveedores de ejemplo de `demo-b`; el primero recibe la orden de ejemplo. */
export const DEMO_B_SUPPLIERS: readonly SampleSupplier[] = [
  {
    legalName: 'Ferretería Mayorista del Norte, S.A. de C.V.',
    tradeName: 'Mayorista del Norte',
    rfc: 'FMN020202CD2',
    phone: '8112345678',
    creditDays: 30,
    contacts: [
      {
        name: 'Laura Méndez',
        jobTitle: 'Ventas',
        phone: '8187654321',
        email: 'ventas@mayoristanorte.example',
      },
    ],
  },
];

/** Marca de idempotencia de la orden de ejemplo (`purchase_orders.notes`). */
export const SAMPLE_ORDER_NOTES = 'Orden de ejemplo del seed';

/** Razón social de los proveedores creados y de los que ya existían. */
export interface SupplierSeedSummary {
  created: string[];
  existing: string[];
}

export interface PurchaseSeedSummary {
  suppliers: SupplierSeedSummary;
  /** Folios de la orden y de su recepción, si se crearon en esta corrida. */
  created: { folio: string; receiptFolio: string } | null;
  /** Por qué no se creó la orden (ya existe o falta algo). */
  skipped: string | null;
}

const SAMPLE_ORDER = {
  sku: 'DEMOB-PIN-BL',
  quantity: '4',
  received: '2',
  unitCost: '310.0000',
  taxProfile: 'IVA_16',
  creditDays: 30,
} as const;
const WAREHOUSE_CODE = 'principal';
const CREATOR = 'qa-almacen';
const AUTHORIZER = 'qa-gerente';

/**
 * Proveedores de ejemplo (design de compras §12): busca cada uno por
 * `(organizationId, rfc)`; si existe no lo toca (ni sus contactos); si no, lo
 * crea sin autor (`createdById = null`) con sus contactos en orden. Sin
 * auditoría. Una segunda corrida no escribe nada.
 */
export async function seedSupplierSample(
  tx: Tx,
  organizationId: string,
  sample: readonly SampleSupplier[],
): Promise<SupplierSeedSummary> {
  const summary: SupplierSeedSummary = { created: [], existing: [] };
  for (const supplier of sample) {
    const found = await tx.supplier.findUnique({
      where: {
        organizationId_rfc: { organizationId, rfc: supplier.rfc },
      },
      select: { id: true },
    });
    if (found) {
      summary.existing.push(supplier.legalName);
      continue;
    }
    const created = await tx.supplier.create({
      data: {
        organizationId,
        legalName: supplier.legalName,
        tradeName: supplier.tradeName,
        rfc: supplier.rfc,
        phone: supplier.phone,
        creditDays: supplier.creditDays,
        searchText: normalizeSearchText(
          [supplier.legalName, supplier.tradeName, supplier.rfc]
            .filter((s) => s != null)
            .join(' '),
        ),
        createdById: null,
      },
      select: { id: true },
    });
    if (supplier.contacts.length > 0) {
      await tx.supplierContact.createMany({
        data: supplier.contacts.map((contact, index) => ({
          organizationId,
          supplierId: created.id,
          position: index + 1,
          ...contact,
        })),
      });
    }
    summary.created.push(supplier.legalName);
  }
  return summary;
}

/**
 * Orden de ejemplo de `demo-b` (design de compras §12): 4 pza de
 * `DEMOB-PIN-BL` a 310.0000 creada por qa-almacen, autorizada por qa-gerente
 * y recibida 2 de 4 por qa-almacen con el escritor del servicio (el ledger
 * registra la entrada; nunca se escribe un saldo a mano). Historial: `null →
 * draft`, `draft → authorized`, `authorized → partially_received`. Salta si
 * falta algo o si ya existe una orden del proveedor con `SAMPLE_ORDER_NOTES`.
 * Sin auditoría. Se llama después de `seedQaUsers`, en su transacción.
 */
export async function seedPurchaseSample(
  tx: Tx,
  organizationId: string,
): Promise<PurchaseSeedSummary> {
  // 1. Proveedor.
  const suppliers = await seedSupplierSample(
    tx,
    organizationId,
    DEMO_B_SUPPLIERS,
  );
  const skip = (reason: string): PurchaseSeedSummary => ({
    suppliers,
    created: null,
    skipped: reason,
  });

  // 2. Comprobaciones de salto (lecturas simples).
  const supplier = await tx.supplier.findUniqueOrThrow({
    where: {
      organizationId_rfc: { organizationId, rfc: DEMO_B_SUPPLIERS[0].rfc },
    },
    select: { id: true, isActive: true },
  });
  const existingOrder = await tx.purchaseOrder.findFirst({
    where: {
      organizationId,
      supplierId: supplier.id,
      notes: SAMPLE_ORDER_NOTES,
    },
    select: { folio: true },
  });
  if (existingOrder) {
    return skip(`la orden de ejemplo ya existe (${existingOrder.folio})`);
  }
  if (!supplier.isActive) {
    return skip('el proveedor de ejemplo está inactivo');
  }
  const warehouse = await tx.warehouse.findUnique({
    where: { organizationId_code: { organizationId, code: WAREHOUSE_CODE } },
    select: { id: true, isActive: true },
  });
  if (!warehouse || !warehouse.isActive) {
    return skip(`falta el almacén ${WAREHOUSE_CODE} activo`);
  }
  const variant = await tx.productVariant.findUnique({
    where: { organizationId_sku: { organizationId, sku: SAMPLE_ORDER.sku } },
    select: {
      id: true,
      isActive: true,
      product: { select: { isActive: true } },
    },
  });
  if (!variant || !variant.isActive || !variant.product.isActive) {
    return skip(`falta la variante ${SAMPLE_ORDER.sku} activa`);
  }
  const users = await tx.user.findMany({
    where: { organizationId, username: { in: [CREATOR, AUTHORIZER] } },
    select: { id: true, username: true },
  });
  const creator = users.find((u) => u.username === CREATOR);
  const authorizer = users.find((u) => u.username === AUTHORIZER);
  if (!creator || !authorizer) {
    return skip(`faltan los usuarios ${CREATOR} y ${AUTHORIZER}`);
  }

  // 3. Borrador: fotografía del catálogo y la calculadora, como el servicio.
  const draft = await validateDraft(tx, organizationId, {
    supplierId: supplier.id,
    warehouseId: warehouse.id,
    items: [
      {
        variantId: variant.id,
        quantity: SAMPLE_ORDER.quantity,
        unitCost: SAMPLE_ORDER.unitCost,
        taxProfile: SAMPLE_ORDER.taxProfile,
      },
    ],
  });
  const branchId = draft.warehouse.branchId;
  const ledger = new InventoryLedgerService();
  const sequences = new SequencesService();
  // Bloqueos como la recepción directa (NIT R3): saldos y luego las dos
  // secuencias en orden alfabético, antes de insertar la orden.
  await ledger.lock(tx, organizationId, [
    { variantId: variant.id, warehouseId: warehouse.id },
  ]);
  await sequences.lock(tx, organizationId, [
    goodsReceiptSequenceCode(branchId),
    purchaseOrderSequenceCode(branchId),
  ]);
  const folio = formatPurchaseFolio(
    'OC',
    draft.warehouse.branchCode,
    await sequences.next(
      tx,
      organizationId,
      purchaseOrderSequenceCode(branchId),
    ),
  );
  const order = await insertOrder(tx, {
    organizationId,
    branchId,
    warehouseId: warehouse.id,
    supplierId: supplier.id,
    folio,
    status: 'draft',
    origin: 'normal',
    createdById: creator.id,
    notes: SAMPLE_ORDER_NOTES,
    expectedDate: null,
    lines: draft.lines,
    calc: draft.calc,
  });

  // Autorización: las columnas y el evento que escribe el servicio.
  const authorizedAt = new Date();
  await tx.purchaseOrder.update({
    where: { id: order.id },
    data: {
      status: 'authorized',
      authorizedById: authorizer.id,
      authorizedAt,
    },
  });
  await tx.purchaseOrderEvent.create({
    data: {
      organizationId,
      purchaseOrderId: order.id,
      fromStatus: 'draft',
      status: 'authorized',
      createdById: authorizer.id,
      createdAt: authorizedAt,
    },
  });

  // 4. Recepción parcial (2 de 4), sin factura, a crédito.
  const now = new Date();
  const receivedOn = businessDate(now);
  const [item] = order.items;
  const written = await writeReceipt(
    tx,
    { ledger, sequences },
    {
      organizationId,
      actorId: creator.id,
      order: {
        id: order.id,
        branchId,
        warehouseId: warehouse.id,
        supplierId: supplier.id,
      },
      receivedOn,
      terms: {
        invoiceFolio: null,
        invoiceDate: null,
        paymentTerms: 'credit',
        creditDays: SAMPLE_ORDER.creditDays,
        dueDate: dueDate({
          invoiceDate: null,
          receivedOn,
          creditDays: SAMPLE_ORDER.creditDays,
        }),
      },
      items: order.items,
      received: new Map([[item.id, new Prisma.Decimal(SAMPLE_ORDER.received)]]),
    },
  );
  await tx.purchaseOrder.update({
    where: { id: order.id },
    data: { status: written.status },
  });
  await tx.purchaseOrderEvent.create({
    data: {
      organizationId,
      purchaseOrderId: order.id,
      fromStatus: 'authorized',
      status: written.status,
      goodsReceiptId: written.receiptId,
      createdById: creator.id,
      createdAt: now,
    },
  });
  return {
    suppliers,
    created: { folio, receiptFolio: written.receiptFolio },
    skipped: null,
  };
}
