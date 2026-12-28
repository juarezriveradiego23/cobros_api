import { Prisma } from '../../../generated/prisma/client.js';

type Decimal = Prisma.Decimal;

export type PaymentMethodCode = 'cash' | 'card' | 'transfer';

export interface PaymentInput {
  method: PaymentMethodCode;
  /** Lo que entrega el cliente (> 0, 2 decimales). */
  amount: Decimal;
  /** Tarjeta y transferencia; ya sin espacios a los lados. */
  reference?: string | null;
}

export const MAX_PAYMENTS = 5;
/** Número de autorización o referencia del voucher. */
export const CARD_REFERENCE_PATTERN = /^[A-Za-z0-9-]{1,32}$/;
/** 1 a 64 caracteres imprimibles (ASCII y Latin-1). */
export const TRANSFER_REFERENCE_PATTERN = /^[\x20-\x7E\u00A0-\u00FF]{1,64}$/;

export type PaymentShapeProblem =
  | { problem: 'validation_failed'; message: string; paymentLine?: number }
  | { problem: 'card_data_not_allowed'; paymentLine: number; message: string };

/** Algoritmo de Luhn sobre una cadena de dígitos. */
function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) {
        n -= 9;
      }
    }
    sum += n;
  }
  return sum % 10 === 0;
}

/**
 * Una referencia de tarjeta que parece un número de tarjeta (PAN): 13 a 19
 * dígitos que pasan Luhn. Solo se aplica a tarjeta (design §9.1).
 */
export function isLikelyCardNumber(reference: string): boolean {
  return /^[0-9]{13,19}$/.test(reference) && passesLuhn(reference);
}

/**
 * Forma de los pagos (design §5.4, §9.1): de 1 a 5, a lo sumo un efectivo,
 * importes > 0, referencia prohibida en efectivo y obligatoria en tarjeta y
 * transferencia, y ninguna tarjeta con un PAN. `paymentLine` es 1-based.
 */
export function validatePaymentShape(
  payments: readonly PaymentInput[],
): PaymentShapeProblem | null {
  if (payments.length < 1 || payments.length > MAX_PAYMENTS) {
    return {
      problem: 'validation_failed',
      message: `Indica de 1 a ${MAX_PAYMENTS} pagos`,
    };
  }
  if (payments.filter((p) => p.method === 'cash').length > 1) {
    return {
      problem: 'validation_failed',
      message: 'Solo se admite un pago en efectivo por venta',
    };
  }
  for (const [index, payment] of payments.entries()) {
    const paymentLine = index + 1;
    const reference = payment.reference ?? null;
    if (!payment.amount.greaterThan(0)) {
      return {
        problem: 'validation_failed',
        paymentLine,
        message: 'El importe del pago debe ser mayor que 0',
      };
    }
    if (payment.method === 'cash' && reference !== null) {
      return {
        problem: 'validation_failed',
        paymentLine,
        message: 'El pago en efectivo no lleva referencia',
      };
    }
    if (payment.method === 'card') {
      if (reference === null || !CARD_REFERENCE_PATTERN.test(reference)) {
        return {
          problem: 'validation_failed',
          paymentLine,
          message:
            'La referencia de la tarjeta debe tener de 1 a 32 letras, números o guiones',
        };
      }
      if (isLikelyCardNumber(reference)) {
        return {
          problem: 'card_data_not_allowed',
          paymentLine,
          message:
            'La referencia parece un número de tarjeta; captura solo el número de autorización',
        };
      }
    }
    if (
      payment.method === 'transfer' &&
      (reference === null || !TRANSFER_REFERENCE_PATTERN.test(reference))
    ) {
      return {
        problem: 'validation_failed',
        paymentLine,
        message:
          'La referencia de la transferencia debe tener de 1 a 64 caracteres',
      };
    }
  }
  return null;
}

export interface AppliedPayment {
  /** 1-based, en el orden de la petición. */
  line: number;
  method: PaymentMethodCode;
  /** Monto aplicado a la venta (efectivo: recibido − cambio). */
  amount: Decimal;
  /** Lo que entregó el cliente. */
  tendered: Decimal;
  /** Cambio (solo efectivo; 0 en los demás). */
  change: Decimal;
}

export type ApplyPaymentsResult =
  | {
      ok: true;
      lines: AppliedPayment[];
      change: Decimal;
      /** Efectivo recibido (0 sin efectivo). */
      cashReceived: Decimal;
    }
  | { ok: false; problem: 'insufficient_payment'; missing: Decimal }
  | { ok: false; problem: 'non_cash_overpayment' | 'cash_not_needed' };

/**
 * Reglas de cobro contra el total del servidor (design §9.1, RF-31), con la
 * forma ya validada: `sum < total` → `insufficient_payment`; los pagos que no
 * son efectivo pasan del total → `non_cash_overpayment`; hay efectivo y los
 * demás ya cubren el total → `cash_not_needed`. Si no, solo el efectivo da
 * cambio y Σ aplicados = total.
 */
export function applyPayments(
  total: Decimal,
  payments: readonly PaymentInput[],
): ApplyPaymentsResult {
  const zero = new Prisma.Decimal(0);
  const cash = payments.find((p) => p.method === 'cash');
  const nonCash = payments
    .filter((p) => p.method !== 'cash')
    .reduce((acc, p) => acc.plus(p.amount), zero);
  const sum = nonCash.plus(cash?.amount ?? zero);
  if (sum.lessThan(total)) {
    return {
      ok: false,
      problem: 'insufficient_payment',
      missing: total.minus(sum),
    };
  }
  if (nonCash.greaterThan(total)) {
    return { ok: false, problem: 'non_cash_overpayment' };
  }
  if (cash && nonCash.equals(total)) {
    return { ok: false, problem: 'cash_not_needed' };
  }
  const change = sum.minus(total);
  return {
    ok: true,
    change,
    cashReceived: cash?.amount ?? zero,
    lines: payments.map((payment, index) => {
      const isCash = payment.method === 'cash';
      return {
        line: index + 1,
        method: payment.method,
        amount: isCash ? payment.amount.minus(change) : payment.amount,
        tendered: payment.amount,
        change: isCash ? change : zero,
      };
    }),
  };
}
