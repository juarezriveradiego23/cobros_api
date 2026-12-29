import { addDays, businessDate, dueDate } from './business-date.js';

describe('fechas de negocio (design de compras §9)', () => {
  it('businessDate: el día en Ciudad de México', () => {
    expect(businessDate(new Date('2026-12-31T05:59:59Z'))).toBe('2026-12-30');
    expect(businessDate(new Date('2026-12-31T06:00:00Z'))).toBe('2026-12-31');
    expect(businessDate(new Date('2026-12-31T05:59:59Z'), 'UTC')).toBe(
      '2026-12-31',
    );
  });

  it('addDays: cruza mes, año y febrero (bisiesto y no)', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2028-02-29', 365)).toBe('2029-02-28');
    expect(addDays('2026-03-31', 0)).toBe('2026-03-31');
  });

  it('addDays: fecha o días inválidos son un bug (Error)', () => {
    expect(() => addDays('2026-1-01', 1)).toThrow(Error);
    expect(() => addDays('2026-01-01', 1.5)).toThrow(Error);
  });

  it('dueDate: ejemplos de RN-29', () => {
    expect(
      dueDate({
        invoiceDate: '2026-12-20',
        receivedOn: '2026-12-29',
        creditDays: 30,
      }),
    ).toBe('2027-01-19');
    expect(
      dueDate({ invoiceDate: null, receivedOn: '2026-12-31', creditDays: 15 }),
    ).toBe('2027-01-15');
  });
});
