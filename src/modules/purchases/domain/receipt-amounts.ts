import { Prisma, type TaxProfile } from '../../../generated/prisma/client.js';
import { TAX_RATES } from '../../catalog/domain/tax.js';
import {
  divHalfUp,
  money,
  scaled,
  taxBasisPoints,
  type PurchaseDiscountType,
} from './purchase-calculator.js';

type Decimal = Prisma.Decimal;

/** Lo que la recepción necesita de la partida de la orden (columnas de `purchase_items`). */
export interface ReceiptLineInput {
  /** q pedida. */
  quantity: Decimal;
  /** c capturado. */
  unitCost: Decimal;
  taxProfile: TaxProfile;
  discountType: PurchaseDiscountType | null;
  discountValue: Decimal | null;
  /** S de la partida. */
  grossAmount: Decimal;
  /** D de la partida. */
  discountAmount: Decimal;
}

export interface ReceiptAmounts {
  taxProfile: TaxProfile;
  taxRate: Decimal;
  grossAmount: Decimal;
  discountAmount: Decimal;
  netAmount: Decimal;
  taxAmount: Decimal;
  totalAmount: Decimal;
}

/**
 * Importes de una recepción de `received` unidades de una partida que ya
 * tenía `receivedBefore` recibidas (design de compras §7.4, D8). Se calculan
 * acumulados: `Sᵣ = Sacum(Q1) − Sacum(Q0)` y `Dᵣ = Dacum(Q1) − Dacum(Q0)`, así
 * que cada importe es ≥ 0 y la recepción que completa la partida deja
 * `Σ Sᵣ = S` y `Σ Dᵣ = D`. El IVA es el de la base de la recepción (RN-14).
 */
export function receiptAmounts(
  line: ReceiptLineInput,
  receivedBefore: Decimal,
  received: Decimal,
): ReceiptAmounts {
  const q = scaled(line.quantity, 3);
  const c4 = scaled(line.unitCost, 4);
  const sc = scaled(line.grossAmount, 2);
  const dc = scaled(line.discountAmount, 2);
  const q0 = scaled(receivedBefore, 3);
  const q1 = q0 + scaled(received, 3);
  if (q0 < 0n || q1 <= q0 || q1 > q) {
    throw new Error(
      'receiptAmounts: cantidades fuera de rango (0 ≤ antes < después ≤ pedida)',
    );
  }
  const sAcum = (acc: bigint) => divHalfUp(acc * c4, 100_000n);
  const dAcum = (acc: bigint): bigint => {
    if (line.discountType === null) {
      return 0n;
    }
    if (line.discountType === 'percent') {
      return divHalfUp(sAcum(acc) * scaled(line.discountValue!, 2), 10_000n);
    }
    // Monto: 0 < D ≤ S, así que S > 0.
    return divHalfUp(dc * sAcum(acc), sc);
  };
  const sr = sAcum(q1) - sAcum(q0);
  const dr = dAcum(q1) - dAcum(q0);
  const nr = sr - dr;
  const ivar = divHalfUp(nr * taxBasisPoints(line.taxProfile), 10_000n);
  return {
    taxProfile: line.taxProfile,
    taxRate: new Prisma.Decimal(TAX_RATES[line.taxProfile]),
    grossAmount: money(sr),
    discountAmount: money(dr),
    netAmount: money(nr),
    taxAmount: money(ivar),
    totalAmount: money(nr + ivar),
  };
}
