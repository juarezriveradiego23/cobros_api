import {
  formatPurchaseFolio,
  goodsReceiptSequenceCode,
  purchaseOrderSequenceCode,
} from './purchase-folio.js';

const BRANCH = '0194F5C0-0000-7000-8000-0000000000AB';
const SEQUENCE_CODE_CHECK = /^[a-z_]{2,32}(:[0-9a-f-]{36})?$/;

describe('folios de compras (RN-32, RN-33)', () => {
  it('códigos de secuencia por sucursal en minúsculas, dentro de sequences_code_check', () => {
    expect(purchaseOrderSequenceCode(BRANCH)).toBe(
      'purchase_order:0194f5c0-0000-7000-8000-0000000000ab',
    );
    expect(goodsReceiptSequenceCode(BRANCH)).toBe(
      'goods_receipt:0194f5c0-0000-7000-8000-0000000000ab',
    );
    expect(purchaseOrderSequenceCode(BRANCH)).toMatch(SEQUENCE_CODE_CHECK);
    expect(goodsReceiptSequenceCode(BRANCH)).toMatch(SEQUENCE_CODE_CHECK);
  });

  it('formatPurchaseFolio: prefijo, sucursal en mayúsculas y al menos 6 dígitos', () => {
    expect(formatPurchaseFolio('OC', 'matriz', 1n)).toBe('OC-MATRIZ-000001');
    expect(formatPurchaseFolio('RC', 'matriz', 42n)).toBe('RC-MATRIZ-000042');
    expect(formatPurchaseFolio('OC', 'suc-norte', 1_000_000n)).toBe(
      'OC-SUC-NORTE-1000000',
    );
  });

  it('cumple purchase_orders_folio_check y goods_receipts_folio_check', () => {
    for (const branch of ['ab', 'matriz', 'a'.repeat(32), 'centro-2']) {
      expect(formatPurchaseFolio('OC', branch, 7n)).toMatch(
        /^OC-[A-Z0-9-]{2,32}-[0-9]{6,}$/,
      );
      expect(formatPurchaseFolio('RC', branch, 7n)).toMatch(
        /^RC-[A-Z0-9-]{2,32}-[0-9]{6,}$/,
      );
    }
  });
});
