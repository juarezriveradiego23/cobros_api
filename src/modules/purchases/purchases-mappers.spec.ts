import { Prisma } from '../../generated/prisma/client.js';
import {
  dateOnly,
  taxDetailsOf,
  toPurchaseOrderDetail,
  toPurchaseOrderSummary,
  type PurchaseItemRow,
  type PurchaseOrderRow,
} from './purchases-mappers.js';

const d = (value: string) => new Prisma.Decimal(value);
const NOW = new Date('2026-12-29T18:00:00.000Z');
const ACTOR = { id: 'u1', username: 'gerente' };

/** Claves † de compras (design de compras §5.2). */
const COST_KEYS = new Set([
  'total',
  'totals',
  'unitCost',
  'discount',
  'grossAmount',
  'discountAmount',
  'netAmount',
  'taxAmount',
  'totalAmount',
  'inventoryUnitCost',
]);

function costKeysIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    value.forEach((item) => costKeysIn(item, found));
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (COST_KEYS.has(key)) found.add(key);
      costKeysIn(child, found);
    }
  }
  return found;
}

const item = (
  line: number,
  taxProfile: PurchaseItemRow['taxProfile'],
  taxRate: string,
  net: string,
  tax: string,
): PurchaseItemRow => ({
  id: `i${line}`,
  lineNumber: line,
  variantId: `v${line}`,
  productId: `p${line}`,
  sku: `SKU-${line}`,
  productName: 'Producto',
  variantName: 'Única',
  unitCode: line === 2 ? 'kg' : 'pza',
  unitSymbol: line === 2 ? 'kg' : 'pza',
  unitPrecision: line === 2 ? 3 : 0,
  quantity: d(line === 2 ? '1.25' : '2'),
  unitCost: d('10'),
  taxProfile,
  taxRate: d(taxRate),
  discountType: line === 1 ? 'percent' : null,
  discountValue: line === 1 ? d('10') : null,
  grossAmount: d(net),
  discountAmount: d('0'),
  netAmount: d(net),
  taxAmount: d(tax),
  totalAmount: d(net).plus(d(tax)),
  inventoryUnitCost: d('10'),
  receivedQuantity: d('1'),
  notReceivedQuantity: null,
  variant: { isActive: true, product: { isActive: line !== 3 } },
});

function orderRow(): PurchaseOrderRow {
  // Partidas desordenadas por perfil: el desglose sale en el orden de TAX_PROFILES.
  const items = [
    item(1, 'EXENTO', '0', '5.00', '0.00'),
    item(2, 'IVA_0', '0', '7.00', '0.00'),
    item(3, 'IVA_16', '0.16', '100.00', '16.00'),
    item(4, 'IVA_8', '0.08', '50.00', '4.00'),
    item(5, 'IVA_16', '0.16', '10.00', '1.60'),
  ];
  return {
    id: 'o1',
    folio: 'OC-MATRIZ-000001',
    status: 'partially_received',
    origin: 'normal',
    lineCount: items.length,
    subtotal: d('172.00'),
    discountTotal: d('0.00'),
    taxTotal: d('21.60'),
    total: d('193.60'),
    createdAt: NOW,
    authorizedAt: NOW,
    receivedAt: null,
    version: 2,
    notes: null,
    expectedDate: new Date('2027-01-15T00:00:00.000Z'),
    updatedAt: NOW,
    closedAt: null,
    closeReason: null,
    cancelledAt: null,
    cancelReason: null,
    warehouse: { id: 'w1', code: 'principal', name: 'Principal', isActive: true },
    branch: { id: 'b1', code: 'matriz', name: 'Matriz' },
    supplier: {
      id: 's1',
      legalName: 'Proveedor, S.A.',
      tradeName: null,
      rfc: 'DCE010101AB1',
      phone: null,
      email: null,
      creditDays: 30,
      isActive: true,
      contacts: [
        { id: 'c2', name: 'Primero', jobTitle: null, phone: null, email: null },
        { id: 'c1', name: 'Segundo', jobTitle: null, phone: null, email: null },
      ],
    },
    createdBy: ACTOR,
    authorizedBy: ACTOR,
    closedBy: null,
    cancelledBy: null,
    items,
    events: [
      {
        fromStatus: null,
        status: 'draft',
        reason: null,
        createdAt: NOW,
        createdBy: ACTOR,
        goodsReceipt: null,
      },
    ],
    receipts: [
      {
        id: 'r1',
        folio: 'RC-MATRIZ-000001',
        receivedOn: new Date('2026-12-29T00:00:00.000Z'),
        createdAt: NOW,
        createdBy: ACTOR,
        supplierInvoiceFolio: 'F-100',
        supplierInvoiceDate: new Date('2026-12-20T00:00:00.000Z'),
        paymentTerms: 'credit',
        creditDays: 30,
        dueDate: new Date('2027-01-19T00:00:00.000Z'),
        paymentStatus: 'pending',
        subtotal: d('0.80'),
        discountTotal: d('0.00'),
        taxTotal: d('0.00'),
        total: d('0.80'),
        items: [
          {
            purchaseItemId: 'i2',
            lineNumber: 2,
            quantity: d('1'),
            unitCost: d('0.8'),
            taxProfile: 'IVA_0',
            taxRate: d('0'),
            grossAmount: d('0.80'),
            discountAmount: d('0'),
            netAmount: d('0.80'),
            taxAmount: d('0'),
            totalAmount: d('0.80'),
          },
        ],
      },
    ],
  };
}

const HEADER = {
  tradeName: 'Demo',
  footer: null,
  branchName: 'Matriz',
  address: null,
  phone: null,
};

describe('purchases-mappers', () => {
  it('sin inventory.read_costs no aparece ninguna clave † en el detalle ni en el resumen', () => {
    const detail = toPurchaseOrderDetail(orderRow(), {
      showCosts: false,
      header: HEADER,
    });
    expect([...costKeysIn(detail)]).toEqual([]);
    const summary = toPurchaseOrderSummary(orderRow(), null, false);
    expect([...costKeysIn(summary)]).toEqual([]);
    // Lo que no es costo sí está.
    expect(detail.items[0]).toMatchObject({
      quantity: '2',
      receivedQuantity: '1',
      pendingQuantity: '1',
      taxProfile: 'EXENTO',
    });
  });

  it('con inventory.read_costs trae costos, totales y el desglose en el orden de TAX_PROFILES', () => {
    const detail = toPurchaseOrderDetail(orderRow(), {
      showCosts: true,
      header: HEADER,
    });
    expect(detail.total).toBe('193.60');
    expect(detail.totals!.taxDetails).toEqual([
      { taxProfile: 'IVA_16', taxRate: '0.16', base: '110.00', tax: '17.60' },
      { taxProfile: 'IVA_8', taxRate: '0.08', base: '50.00', tax: '4.00' },
      { taxProfile: 'IVA_0', taxRate: '0.00', base: '7.00', tax: '0.00' },
      { taxProfile: 'EXENTO', taxRate: '0.00', base: '5.00', tax: '0.00' },
    ]);
    expect(detail.items[0]).toMatchObject({
      unitCost: '10.0000',
      discount: { type: 'percent', value: '10.00' },
      inventoryUnitCost: '10.0000',
    });
    expect(detail.items[1].discount).toBeNull();
    expect(detail.receipts[0].totals!.taxDetails).toEqual([
      { taxProfile: 'IVA_0', taxRate: '0.00', base: '0.80', tax: '0.00' },
    ]);
  });

  it('fechas de día, precisión de la foto, contactos en el orden dado e isActive con el producto', () => {
    const detail = toPurchaseOrderDetail(orderRow(), {
      showCosts: false,
      header: HEADER,
    });
    expect(detail.expectedDate).toBe('2027-01-15');
    expect(detail.earliestDueDate).toBe('2027-01-19');
    expect(detail.receipts[0]).toMatchObject({
      receivedOn: '2026-12-29',
      invoiceDate: '2026-12-20',
      dueDate: '2027-01-19',
      items: [{ itemId: 'i2', line: 2, quantity: '1.000' }],
    });
    expect(detail.items[1].quantity).toBe('1.250');
    expect(detail.items[2].isActive).toBe(false);
    expect(detail.supplier.contacts.map((c) => c.id)).toEqual(['c2', 'c1']);
    expect(dateOnly(null)).toBeNull();
  });

  it('taxDetailsOf omite los perfiles ausentes', () => {
    expect(
      taxDetailsOf([
        {
          taxProfile: 'IVA_8',
          taxRate: d('0.08'),
          netAmount: d('1.00'),
          taxAmount: d('0.08'),
        },
      ]),
    ).toEqual([
      { taxProfile: 'IVA_8', taxRate: '0.08', base: '1.00', tax: '0.08' },
    ]);
  });
});
