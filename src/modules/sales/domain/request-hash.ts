import { createHash } from 'node:crypto';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { DiscountType } from './sale-calculator.js';
import type { PaymentMethodCode } from './payment-rules.js';

type Decimal = Prisma.Decimal;

export type CommerceOperationKind =
  | 'sale_confirm'
  | 'sale_cancel'
  | 'cash_session_open'
  | 'cash_session_close'
  | 'cash_movement'
  | 'payment_verify'
  | 'payment_reject'
  | 'refund_complete'
  | 'refund_reject';

/**
 * Hash de un comando comercial idempotente (design §7.3): SHA-256 hex de
 * `JSON.stringify({ kind, payload })`. Los `*Payload` de abajo arman el
 * `payload` canónico: ids en minúsculas, importes y cantidades con
 * `toFixed()` sin argumento (`"2"` = `"2.000"`) y textos tras trim. El
 * supervisor (usuario y PIN) nunca entra: el PIN sería recuperable por fuerza
 * bruta. `actorId` sí: la misma clave de otro usuario es 409.
 */
export function commerceHash(
  kind: CommerceOperationKind,
  payload: unknown,
): string {
  return createHash('sha256')
    .update(JSON.stringify({ kind, payload }))
    .digest('hex');
}

const id = (value: string) => value.toLowerCase();
const text = (value: string | null | undefined) =>
  value === null || value === undefined ? null : value.trim();

export interface SaleConfirmCommand {
  actorId: string;
  items: readonly {
    variantId: string;
    quantity: Decimal;
    discount?: { type: DiscountType; value: Decimal } | null;
  }[];
  globalDiscount?: { type: DiscountType; value: Decimal } | null;
  payments: readonly {
    method: PaymentMethodCode;
    amount: Decimal;
    reference?: string | null;
  }[];
  expectedTotal: Decimal;
  clientCreatedAt?: string | Date | null;
  deviceId?: string | null;
}

export function saleConfirmPayload(command: SaleConfirmCommand) {
  return {
    actorId: id(command.actorId),
    items: command.items.map((item) => [
      id(item.variantId),
      item.quantity.toFixed(),
      item.discount?.type ?? null,
      item.discount ? item.discount.value.toFixed() : null,
    ]),
    globalDiscount: command.globalDiscount
      ? [command.globalDiscount.type, command.globalDiscount.value.toFixed()]
      : null,
    payments: command.payments.map((payment) => [
      payment.method,
      payment.amount.toFixed(),
      text(payment.reference),
    ]),
    expectedTotal: command.expectedTotal.toFixed(),
    clientCreatedAt:
      command.clientCreatedAt === null || command.clientCreatedAt === undefined
        ? null
        : new Date(command.clientCreatedAt).toISOString(),
    deviceId: command.deviceId ? id(command.deviceId) : null,
  };
}

export function saleCancelPayload(command: {
  actorId: string;
  saleId: string;
  reason: string;
}) {
  return {
    actorId: id(command.actorId),
    saleId: id(command.saleId),
    reason: command.reason.trim(),
  };
}

export function cashSessionOpenPayload(command: {
  actorId: string;
  cashRegisterId: string;
  openingFloat: Decimal;
}) {
  return {
    actorId: id(command.actorId),
    cashRegisterId: id(command.cashRegisterId),
    openingFloat: command.openingFloat.toFixed(),
  };
}

export function cashSessionClosePayload(command: {
  actorId: string;
  sessionId: string;
  countedCash: Decimal;
  notes?: string | null;
  reason?: string | null;
}) {
  return {
    actorId: id(command.actorId),
    sessionId: id(command.sessionId),
    countedCash: command.countedCash.toFixed(),
    notes: text(command.notes),
    reason: text(command.reason),
  };
}

export function cashMovementPayload(command: {
  actorId: string;
  sessionId: string;
  type: 'in' | 'out';
  amount: Decimal;
  reason: string;
}) {
  return {
    actorId: id(command.actorId),
    sessionId: id(command.sessionId),
    type: command.type,
    amount: command.amount.toFixed(),
    reason: command.reason.trim(),
  };
}

/** `payment_verify` (sin motivo) y `payment_reject` (con motivo). */
export function paymentDecisionPayload(command: {
  actorId: string;
  paymentId: string;
  reason?: string | null;
}) {
  return {
    actorId: id(command.actorId),
    paymentId: id(command.paymentId),
    reason: text(command.reason),
  };
}

/** `refund_complete`: forma, referencia y notas de la devolución. */
export function refundCompletePayload(command: {
  actorId: string;
  refundId: string;
  method: 'transfer' | 'cash';
  reference?: string | null;
  notes?: string | null;
}) {
  return {
    actorId: id(command.actorId),
    refundId: id(command.refundId),
    method: command.method,
    reference: text(command.reference),
    notes: text(command.notes),
  };
}

/** `refund_reject`: motivo. */
export function refundRejectPayload(command: {
  actorId: string;
  refundId: string;
  reason: string;
}) {
  return {
    actorId: id(command.actorId),
    refundId: id(command.refundId),
    reason: command.reason.trim(),
  };
}
