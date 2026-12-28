import { formatSaleFolio, saleSequenceCode } from './sale-folio.js';

const BRANCH = '0194F5C0-0000-7000-8000-0000000000AB';

describe('folios de venta (design §10)', () => {
  it('saleSequenceCode: sale:<branch_id> en minúsculas y dentro de sequences_code_check', () => {
    const code = saleSequenceCode(BRANCH);
    expect(code).toBe('sale:0194f5c0-0000-7000-8000-0000000000ab');
    expect(code).toMatch(/^[a-z_]{2,32}(:[0-9a-f-]{36})?$/);
  });

  it('formatSaleFolio: mayúsculas y al menos 6 dígitos', () => {
    expect(formatSaleFolio('matriz', 1n)).toBe('MATRIZ-000001');
    expect(formatSaleFolio('matriz', 123n)).toBe('MATRIZ-000123');
    expect(formatSaleFolio('matriz', 999_999n)).toBe('MATRIZ-999999');
    expect(formatSaleFolio('matriz', 1_000_000n)).toBe('MATRIZ-1000000');
    expect(formatSaleFolio('suc-norte', 42n)).toBe('SUC-NORTE-000042');
  });

  it('cumple sales_folio_check con códigos de sucursal de 2 a 32 caracteres', () => {
    const check = /^[A-Z0-9-]{2,32}-[0-9]{6,}$/;
    for (const branch of ['ab', 'matriz', 'a'.repeat(32), 'centro-2']) {
      expect(formatSaleFolio(branch, 7n)).toMatch(check);
    }
  });
});
