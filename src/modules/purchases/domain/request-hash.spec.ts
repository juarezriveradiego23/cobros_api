import { Prisma } from '../../../generated/prisma/client.js';
import { operationHash } from '../../inventory/domain/request-hash.js';
import {
  authorizePayload,
  directReceiptPayload,
  reasonPayload,
  receiptPayload,
  type DirectReceiptCommand,
  type ReceiptCommand,
} from './request-hash.js';

const d = (value: string) => new Prisma.Decimal(value);
const ORDER = '0194f5c0-0000-7000-8000-000000000001';
const ACTOR = '0194f5c0-0000-7000-8000-0000000000a1';
const OTHER_ACTOR = '0194f5c0-0000-7000-8000-0000000000a2';
const ITEM_A = '0194f5c0-0000-7000-8000-00000000000a';
const ITEM_B = '0194f5c0-0000-7000-8000-00000000000b';
const SUPPLIER = '0194f5c0-0000-7000-8000-0000000000c1';
const WAREHOUSE = '0194f5c0-0000-7000-8000-0000000000d1';
const VARIANT = '0194f5c0-0000-7000-8000-0000000000e1';

const receiveHash = (command: ReceiptCommand) =>
  operationHash('purchase_receive', ORDER, receiptPayload(command));
const directHash = (command: DirectReceiptCommand) =>
  operationHash('purchase_receive_direct', null, directReceiptPayload(command));

const receive = (
  items: [string, string][],
  extra: Partial<ReceiptCommand> = {},
): ReceiptCommand => ({
  actorId: ACTOR,
  items: items.map(([itemId, quantity]) => ({ itemId, quantity: d(quantity) })),
  ...extra,
});

const direct = (
  extra: Partial<DirectReceiptCommand> = {},
  item: Partial<DirectReceiptCommand['items'][number]> = {},
): DirectReceiptCommand => ({
  actorId: ACTOR,
  supplierId: SUPPLIER,
  warehouseId: WAREHOUSE,
  items: [
    { variantId: VARIANT, quantity: d('2'), unitCost: d('10.5'), ...item },
  ],
  ...extra,
});

describe('payloads de compras (design de compras §6)', () => {
  it('recibir: "3" = "3.000", orden por id, sin las de 0, ids en minúsculas', () => {
    expect(receiveHash(receive([[ITEM_A, '3']]))).toBe(
      receiveHash(receive([[ITEM_A, '3.000']])),
    );
    expect(
      receiveHash(
        receive([
          [ITEM_B, '2'],
          [ITEM_A, '1'],
        ]),
      ),
    ).toBe(
      receiveHash(
        receive([
          [ITEM_A.toUpperCase(), '1'],
          [ITEM_B, '2'],
        ]),
      ),
    );
    expect(
      receiveHash(
        receive([
          [ITEM_A, '1'],
          [ITEM_B, '0'],
        ]),
      ),
    ).toBe(receiveHash(receive([[ITEM_A, '1']])));
    expect(receiptPayload(receive([[ITEM_A, '1.250']]))).toEqual({
      actorId: ACTOR,
      items: [[ITEM_A, '1.25']],
      invoiceFolio: null,
      invoiceDate: null,
      paymentTerms: null,
      creditDays: null,
    });
  });

  it('recibir: factura recortada y condición pedida (no la resuelta)', () => {
    expect(
      receiptPayload(
        receive([[ITEM_A, '1']], {
          invoiceFolio: '  F-001 ',
          invoiceDate: '2026-12-20',
          paymentTerms: 'credit',
          creditDays: 30,
        }),
      ),
    ).toMatchObject({
      invoiceFolio: 'F-001',
      invoiceDate: '2026-12-20',
      paymentTerms: 'credit',
      creditDays: 30,
    });
    expect(
      receiveHash(receive([[ITEM_A, '1']], { paymentTerms: 'credit' })),
    ).not.toBe(receiveHash(receive([[ITEM_A, '1']])));
  });

  it('actorId distinto → hash distinto en todos los comandos', () => {
    expect(receiveHash(receive([[ITEM_A, '1']]))).not.toBe(
      receiveHash(receive([[ITEM_A, '1']], { actorId: OTHER_ACTOR })),
    );
    expect(
      operationHash(
        'purchase_authorize',
        ORDER,
        authorizePayload({ actorId: ACTOR, version: 2 }),
      ),
    ).not.toBe(
      operationHash(
        'purchase_authorize',
        ORDER,
        authorizePayload({ actorId: OTHER_ACTOR, version: 2 }),
      ),
    );
    expect(directHash(direct())).not.toBe(
      directHash(direct({ actorId: OTHER_ACTOR })),
    );
    expect(reasonPayload({ actorId: ACTOR, reason: '  x ' })).toEqual({
      actorId: ACTOR,
      reason: 'x',
    });
  });

  it('directa: taxProfile omitido ≠ IVA_16 (el payload es el del cuerpo)', () => {
    expect(directHash(direct())).not.toBe(
      directHash(direct({}, { taxProfile: 'IVA_16' })),
    );
  });

  it('directa: sin descuento y notes vacío dan null; montos sin ceros a la derecha', () => {
    expect(directReceiptPayload(direct({ notes: '   ' }))).toEqual({
      actorId: ACTOR,
      supplierId: SUPPLIER,
      warehouseId: WAREHOUSE,
      notes: null,
      items: [[VARIANT, '2', '10.5', null, null, null]],
      invoiceFolio: null,
      invoiceDate: null,
      paymentTerms: null,
      creditDays: null,
    });
    expect(directHash(direct({}, { unitCost: d('10.5000') }))).toBe(
      directHash(direct()),
    );
    expect(
      directReceiptPayload(
        direct({}, { discount: { type: 'percent', value: d('10.00') } }),
      ).items,
    ).toEqual([[VARIANT, '2', '10.5', null, 'percent', '10']]);
  });
});
