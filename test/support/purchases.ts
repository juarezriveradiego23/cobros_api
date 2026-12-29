import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import type {
  PurchaseOrderDetail,
  SupplierDetail,
} from '../../src/modules/purchases/purchases.types.js';
import { bearer } from './catalog.js';
import { uniqueSuffix } from './fixtures.js';
import { newKey } from './inventory.js';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export type TaxProfile = 'IVA_16' | 'IVA_8' | 'IVA_0' | 'EXENTO';

export interface PurchaseCaseLine {
  quantity: string;
  unitCost: string;
  taxProfile: TaxProfile;
  discount?: { type: 'percent' | 'amount'; value: string };
}
export interface PurchaseCaseAmounts {
  gross: string;
  discount: string;
  net: string;
  tax: string;
  total: string;
}
export interface PurchaseCases {
  version: number;
  orders: {
    name: string;
    lines: PurchaseCaseLine[];
    expected?: {
      lines: (PurchaseCaseAmounts & { inventoryUnitCost: string })[];
      subtotal: string;
      discountTotal: string;
      taxTotal: string;
      total: string;
      taxDetails: { taxProfile: TaxProfile; base: string; tax: string }[];
    };
    expectedError?: string;
    expectedErrorLine?: number;
  }[];
  receipts: {
    name: string;
    line: PurchaseCaseLine;
    received: string[];
    expected: PurchaseCaseAmounts[];
  }[];
}

/** `src/modules/purchases/domain/purchase-cases.json` (casos compartidos con la app, design §7.3). */
export function purchaseCases(): PurchaseCases {
  return JSON.parse(
    readFileSync(
      join(
        import.meta.dirname,
        '../../src/modules/purchases/domain/purchase-cases.json',
      ),
      'utf8',
    ),
  ) as PurchaseCases;
}

/**
 * RFC válido (RN-36) y casi seguro único: letras y homoclave salen de bytes
 * aleatorios, la fecha es 01-01-01. Persona moral (12) o física (13).
 */
export function uniqueRfc(kind: 'moral' | 'fisica' = 'moral'): string {
  const hex = uniqueSuffix() + uniqueSuffix();
  const letter = (i: number) =>
    LETTERS[parseInt(hex.slice(i * 2, i * 2 + 2), 16) % LETTERS.length];
  const prefix = Array.from({ length: kind === 'moral' ? 3 : 4 }, (_, i) =>
    letter(i),
  ).join('');
  return `${prefix}010101${letter(4)}${letter(5)}${parseInt(hex.slice(12, 14), 16) % 10}`;
}

/**
 * `POST /suppliers` que debe responder 201. Sin `overrides` crea un
 * proveedor con razón social única, sin RFC y sin contactos.
 */
export async function createSupplier(
  server: App,
  token: string,
  overrides: Record<string, unknown> = {},
): Promise<SupplierDetail> {
  const res = await request(server)
    .post('/api/v1/suppliers')
    .set(bearer(token))
    .send({ legalName: `Proveedor ${uniqueSuffix()}`, ...overrides });
  if (res.status !== 201) {
    throw new Error(
      `createSupplier esperaba 201 y recibió ${res.status}: ${JSON.stringify(res.body)}`,
    );
  }
  return res.body as SupplierDetail;
}

/** Id del almacén `principal` (el predeterminado de `matriz`) de la organización. */
export async function principalWarehouse(
  prisma: PrismaClient,
  organizationId: string,
): Promise<string> {
  const row = await prisma.warehouse.findUniqueOrThrow({
    where: { organizationId_code: { organizationId, code: 'principal' } },
    select: { id: true },
  });
  return row.id;
}

export interface PurchaseLineBody {
  variantId: string;
  quantity: string;
  unitCost: string;
  taxProfile?: TaxProfile;
  discount?: { type: 'percent' | 'amount'; value: string };
}

/** Cuerpo de `POST/PUT /purchase-orders` (y base de la directa); `extra` agrega notes, expectedDate, … */
export function orderBody(
  supplierId: string,
  warehouseId: string,
  items: PurchaseLineBody[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { supplierId, warehouseId, items, ...extra };
}

/** `POST /purchase-orders` que debe responder 201 (borrador). */
export async function createDraft(
  server: App,
  token: string,
  body: Record<string, unknown>,
): Promise<PurchaseOrderDetail> {
  const res = await request(server)
    .post('/api/v1/purchase-orders')
    .set(bearer(token))
    .send(body);
  if (res.status !== 201) {
    throw new Error(
      `createDraft esperaba 201 y recibió ${res.status}: ${JSON.stringify(res.body)}`,
    );
  }
  return res.body as PurchaseOrderDetail;
}

/** `POST /purchase-orders/:id/authorize` sin comprobar la respuesta. */
export function authorizeOrder(
  server: App,
  token: string,
  orderId: string,
  version: number,
  key = newKey(),
) {
  return request(server)
    .post(`/api/v1/purchase-orders/${orderId}/authorize`)
    .set(bearer(token))
    .set('Idempotency-Key', key)
    .send({ version });
}

/** Borrador + autorizar (los dos deben responder bien); devuelve la orden autorizada. */
export async function createAuthorizedOrder(
  server: App,
  token: string,
  body: Record<string, unknown>,
): Promise<PurchaseOrderDetail> {
  const draft = await createDraft(server, token, body);
  const res = await authorizeOrder(server, token, draft.id, draft.version);
  if (res.status !== 200) {
    throw new Error(
      `createAuthorizedOrder esperaba 200 al autorizar y recibió ${res.status}: ${JSON.stringify(res.body)}`,
    );
  }
  return res.body as PurchaseOrderDetail;
}

/** `POST /purchase-orders/:id/close` o `/cancel` sin comprobar la respuesta. */
export function reasonCommand(
  server: App,
  token: string,
  orderId: string,
  command: 'close' | 'cancel',
  reason = 'Motivo de prueba',
  key = newKey(),
) {
  return request(server)
    .post(`/api/v1/purchase-orders/${orderId}/${command}`)
    .set(bearer(token))
    .set('Idempotency-Key', key)
    .send({ reason });
}

/** `POST /purchase-orders/:id/receipts` sin comprobar la respuesta. `items`: `[itemId, cantidad]`. */
export function receiveOrder(
  server: App,
  token: string,
  orderId: string,
  items: [string, string][],
  extra: Record<string, unknown> = {},
  key = newKey(),
) {
  return request(server)
    .post(`/api/v1/purchase-orders/${orderId}/receipts`)
    .set(bearer(token))
    .set('Idempotency-Key', key)
    .send({
      items: items.map(([itemId, quantity]) => ({ itemId, quantity })),
      ...extra,
    });
}

/** `POST /purchase-orders/direct` sin comprobar la respuesta (cuerpo de `orderBody` + factura y condición). */
export function receiveDirect(
  server: App,
  token: string,
  body: Record<string, unknown>,
  key = newKey(),
) {
  return request(server)
    .post('/api/v1/purchase-orders/direct')
    .set(bearer(token))
    .set('Idempotency-Key', key)
    .send(body);
}

/** Filas que escribe compras + inventario, para comprobar que nada quedó guardado. */
export async function purchaseCounts(
  prisma: PrismaClient,
  organizationId: string,
): Promise<Record<string, number>> {
  const where = { organizationId };
  return {
    purchaseOrders: await prisma.purchaseOrder.count({ where }),
    purchaseItems: await prisma.purchaseItem.count({ where }),
    events: await prisma.purchaseOrderEvent.count({ where }),
    goodsReceipts: await prisma.goodsReceipt.count({ where }),
    goodsReceiptItems: await prisma.goodsReceiptItem.count({ where }),
    inventoryMovements: await prisma.inventoryMovement.count({ where }),
    inventoryOperations: await prisma.inventoryOperation.count({ where }),
    auditLogs: await prisma.auditLog.count({ where }),
  };
}
