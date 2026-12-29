import { Prisma } from '../../../generated/prisma/client.js';
import { operationHash, receivePayload } from './request-hash.js';

const DOC = '0194f5c0-0000-7000-8000-000000000001';
const ITEM_A = '0194f5c0-0000-7000-8000-00000000000a';
const ITEM_B = '0194f5c0-0000-7000-8000-00000000000b';

const receiveHash = (items: [string, string][], documentId = DOC) =>
  operationHash(
    'transfer_receive',
    documentId,
    receivePayload(
      items.map(([itemId, quantity]) => ({
        itemId,
        receivedQuantity: new Prisma.Decimal(quantity),
      })),
    ),
  );

describe('operationHash', () => {
  it('es SHA-256 hex', () => {
    expect(operationHash('adjustment_apply', DOC, null)).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it('distinto por kind y por documento', () => {
    const base = operationHash('adjustment_apply', DOC, null);
    expect(operationHash('transfer_send', DOC, null)).not.toBe(base);
    expect(
      operationHash(
        'adjustment_apply',
        '0194f5c0-0000-7000-8000-000000000002',
        null,
      ),
    ).not.toBe(base);
  });

  it('documentId null (recepción directa): hash válido y distinto de un documento', () => {
    const direct = operationHash('purchase_receive_direct', null, { a: 1 });
    expect(direct).toMatch(/^[0-9a-f]{64}$/);
    expect(direct).toBe(
      operationHash('purchase_receive_direct', null, { a: 1 }),
    );
    expect(direct).not.toBe(
      operationHash('purchase_receive_direct', DOC, { a: 1 }),
    );
  });
  it('el documento en mayúsculas da el mismo hash', () => {
    expect(operationHash('transfer_send', DOC.toUpperCase(), null)).toBe(
      operationHash('transfer_send', DOC, null),
    );
  });

  it('"3" y "3.000" dan el mismo hash', () => {
    expect(receiveHash([[ITEM_A, '3']])).toBe(receiveHash([[ITEM_A, '3.000']]));
  });

  it('partidas en otro orden dan el mismo hash', () => {
    expect(
      receiveHash([
        [ITEM_A, '1'],
        [ITEM_B, '2'],
      ]),
    ).toBe(
      receiveHash([
        [ITEM_B, '2'],
        [ITEM_A, '1'],
      ]),
    );
  });

  it('itemId en mayúsculas da el mismo hash', () => {
    expect(receiveHash([[ITEM_A.toUpperCase(), '1']])).toBe(
      receiveHash([[ITEM_A, '1']]),
    );
  });

  it('distinto por cantidad, sin redondeo', () => {
    expect(receiveHash([[ITEM_A, '2']])).not.toBe(receiveHash([[ITEM_A, '3']]));
    expect(receiveHash([[ITEM_A, '1.2504']])).not.toBe(
      receiveHash([[ITEM_A, '1.250']]),
    );
    expect(receiveHash([[ITEM_A, '1.2505']])).not.toBe(
      receiveHash([[ITEM_A, '1.251']]),
    );
  });
});

describe('receivePayload', () => {
  it('ids en minúsculas, ordenados, cantidades sin ceros a la derecha', () => {
    expect(
      receivePayload([
        {
          itemId: ITEM_B.toUpperCase(),
          receivedQuantity: new Prisma.Decimal('1.250'),
        },
        { itemId: ITEM_A, receivedQuantity: new Prisma.Decimal('0.000') },
      ]),
    ).toEqual([
      [ITEM_A, '0'],
      [ITEM_B, '1.25'],
    ]);
  });
});
