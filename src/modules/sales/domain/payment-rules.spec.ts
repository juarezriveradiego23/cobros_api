import { Prisma } from '../../../generated/prisma/client.js';
import {
  applyPayments,
  isLikelyCardNumber,
  validatePaymentShape,
  type PaymentInput,
} from './payment-rules.js';

const d = (value: string) => new Prisma.Decimal(value);
const cash = (amount: string): PaymentInput => ({
  method: 'cash',
  amount: d(amount),
});
const card = (amount: string, reference = 'AUT-123456'): PaymentInput => ({
  method: 'card',
  amount: d(amount),
  reference,
});
const transfer = (amount: string, reference = 'SPEI 0042'): PaymentInput => ({
  method: 'transfer',
  amount: d(amount),
  reference,
});

const TOTAL = d('252.40');

function applied(payments: PaymentInput[]) {
  const result = applyPayments(TOTAL, payments);
  if (!result.ok) {
    throw new Error(result.problem);
  }
  return {
    change: result.change.toFixed(2),
    cashReceived: result.cashReceived.toFixed(2),
    lines: result.lines.map((l) => [
      l.line,
      l.method,
      l.amount.toFixed(2),
      l.tendered.toFixed(2),
      l.change.toFixed(2),
    ]),
  };
}

describe('applyPayments: ejemplos de design §9.1 (total 252.40)', () => {
  it('tarjeta 200.00 + efectivo 100.00 → cambio 47.60, efectivo aplicado 52.40', () => {
    expect(applied([card('200.00'), cash('100.00')])).toEqual({
      change: '47.60',
      cashReceived: '100.00',
      lines: [
        [1, 'card', '200.00', '200.00', '0.00'],
        [2, 'cash', '52.40', '100.00', '47.60'],
      ],
    });
  });

  it('tarjeta 260.00 + efectivo 10.00 → non_cash_overpayment', () => {
    expect(applyPayments(TOTAL, [card('260.00'), cash('10.00')])).toEqual({
      ok: false,
      problem: 'non_cash_overpayment',
    });
  });

  it('efectivo 250.00 → insufficient_payment (faltan 2.40)', () => {
    const result = applyPayments(TOTAL, [cash('250.00')]);
    expect(result).toMatchObject({
      ok: false,
      problem: 'insufficient_payment',
    });
    expect(
      !result.ok && result.problem === 'insufficient_payment'
        ? result.missing.toFixed(2)
        : null,
    ).toBe('2.40');
  });

  it('tarjeta 252.40 + efectivo 20.00 → cash_not_needed', () => {
    expect(applyPayments(TOTAL, [card('252.40'), cash('20.00')])).toEqual({
      ok: false,
      problem: 'cash_not_needed',
    });
  });

  it('transferencia 152.40 + tarjeta 100.00 → exacto, sin cambio', () => {
    expect(applied([transfer('152.40'), card('100.00')])).toEqual({
      change: '0.00',
      cashReceived: '0.00',
      lines: [
        [1, 'transfer', '152.40', '152.40', '0.00'],
        [2, 'card', '100.00', '100.00', '0.00'],
      ],
    });
  });

  it('Σ aplicados = total en todos los casos válidos', () => {
    for (const payments of [
      [cash('300.00')],
      [card('200.00'), cash('100.00')],
      [transfer('52.40'), card('100.00'), cash('500.00')],
    ]) {
      const result = applyPayments(TOTAL, payments);
      if (!result.ok) throw new Error(result.problem);
      const sum = result.lines.reduce((acc, l) => acc.plus(l.amount), d('0'));
      expect(sum.equals(TOTAL)).toBe(true);
    }
  });
});

describe('validatePaymentShape', () => {
  it('acepta de 1 a 5 pagos con un solo efectivo', () => {
    expect(validatePaymentShape([cash('10')])).toBeNull();
    expect(
      validatePaymentShape([
        cash('10'),
        card('1'),
        card('1', 'B-2'),
        transfer('1'),
        transfer('1', 'otra'),
      ]),
    ).toBeNull();
  });

  it('sin pagos o con 6 → validation_failed', () => {
    expect(validatePaymentShape([])).toMatchObject({
      problem: 'validation_failed',
    });
    expect(
      validatePaymentShape([
        card('1'),
        card('1'),
        card('1'),
        card('1'),
        card('1'),
        card('1'),
      ]),
    ).toMatchObject({ problem: 'validation_failed' });
  });

  it('dos efectivos → validation_failed', () => {
    expect(validatePaymentShape([cash('1'), cash('2')])).toMatchObject({
      problem: 'validation_failed',
      message: 'Solo se admite un pago en efectivo por venta',
    });
  });

  it('referencias: efectivo sin, tarjeta y transferencia con, en formato', () => {
    expect(
      validatePaymentShape([{ ...cash('1'), reference: 'X' }]),
    ).toMatchObject({ problem: 'validation_failed', paymentLine: 1 });
    expect(
      validatePaymentShape([cash('1'), { ...card('1'), reference: null }]),
    ).toMatchObject({ problem: 'validation_failed', paymentLine: 2 });
    expect(validatePaymentShape([card('1', 'AUT 123')])).toMatchObject({
      problem: 'validation_failed',
      paymentLine: 1,
    });
    expect(validatePaymentShape([card('1', 'A'.repeat(33))])).toMatchObject({
      problem: 'validation_failed',
    });
    expect(validatePaymentShape([transfer('1', '')])).toMatchObject({
      problem: 'validation_failed',
      paymentLine: 1,
    });
    expect(validatePaymentShape([transfer('1', 'x'.repeat(65))])).toMatchObject(
      { problem: 'validation_failed' },
    );
    expect(validatePaymentShape([transfer('1', 'Café ñ #12')])).toBeNull();
    expect(validatePaymentShape([transfer('1', 'línea\nnueva')])).toMatchObject(
      { problem: 'validation_failed' },
    );
  });

  it('importe 0 → validation_failed con paymentLine', () => {
    expect(validatePaymentShape([cash('1'), card('0')])).toMatchObject({
      problem: 'validation_failed',
      paymentLine: 2,
    });
  });

  it('tarjeta con un PAN válido (Luhn) → card_data_not_allowed con paymentLine', () => {
    expect(
      validatePaymentShape([cash('1'), card('1', '4111111111111111')]),
    ).toMatchObject({ problem: 'card_data_not_allowed', paymentLine: 2 });
  });
});

describe('isLikelyCardNumber (Luhn)', () => {
  it('4111111111111111 se rechaza; AUT-123456 se acepta; 16 dígitos sin Luhn se aceptan', () => {
    expect(isLikelyCardNumber('4111111111111111')).toBe(true);
    expect(isLikelyCardNumber('AUT-123456')).toBe(false);
    expect(isLikelyCardNumber('4111111111111112')).toBe(false);
    expect(validatePaymentShape([card('1', '4111111111111112')])).toBeNull();
  });

  it('solo de 13 a 19 dígitos', () => {
    // 12 y 20 dígitos que pasan Luhn no cuentan como PAN.
    expect(isLikelyCardNumber('000000000000')).toBe(false);
    expect(isLikelyCardNumber('00000000000000000000')).toBe(false);
    expect(isLikelyCardNumber('0000000000000')).toBe(true);
  });

  it('una transferencia con 18 dígitos (CLABE) que pasa Luhn se acepta', () => {
    expect(isLikelyCardNumber('000000000000000000')).toBe(true);
    expect(
      validatePaymentShape([transfer('1', '000000000000000000')]),
    ).toBeNull();
  });
});
