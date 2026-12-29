import { Prisma } from '../../../generated/prisma/client.js';
import {
  cashMovementPayload,
  cashSessionClosePayload,
  cashSessionOpenPayload,
  commerceHash,
  paymentDecisionPayload,
  refundCompletePayload,
  refundRejectPayload,
  saleCancelPayload,
  saleConfirmPayload,
  type SaleConfirmCommand,
} from './request-hash.js';

const d = (value: string) => new Prisma.Decimal(value);
const ACTOR = '0194f5c0-0000-7000-8000-0000000000a1';
const OTHER = '0194f5c0-0000-7000-8000-0000000000a2';
const VARIANT = '0194f5c0-0000-7000-8000-0000000000b1';

const command = (
  overrides: Partial<SaleConfirmCommand> = {},
): SaleConfirmCommand => ({
  actorId: ACTOR,
  items: [
    {
      variantId: VARIANT,
      quantity: d('2'),
      discount: { type: 'percent', value: d('10') },
    },
  ],
  globalDiscount: null,
  payments: [
    { method: 'card', amount: d('200.00'), reference: 'AUT-1' },
    { method: 'cash', amount: d('100.00') },
  ],
  expectedTotal: d('252.40'),
  clientCreatedAt: '2026-12-28T12:00:00.000-06:00',
  deviceId: null,
  ...overrides,
});

const confirmHash = (overrides: Partial<SaleConfirmCommand> = {}) =>
  commerceHash('sale_confirm', saleConfirmPayload(command(overrides)));

describe('commerceHash (design §7.3)', () => {
  it('SHA-256 hex y estable: el mismo comando da el mismo hash', () => {
    expect(confirmHash()).toMatch(/^[0-9a-f]{64}$/);
    expect(confirmHash()).toBe(confirmHash());
  });

  it('distinto por kind', () => {
    const payload = saleCancelPayload({
      actorId: ACTOR,
      saleId: VARIANT,
      reason: 'x',
    });
    expect(commerceHash('sale_cancel', payload)).not.toBe(
      commerceHash('sale_confirm', payload),
    );
  });

  it('ceros a la derecha no cambian el hash ("2" = "2.000", "100" = "100.00")', () => {
    expect(
      confirmHash({
        items: [
          {
            variantId: VARIANT,
            quantity: d('2.000'),
            discount: { type: 'percent', value: d('10.00') },
          },
        ],
        payments: [
          { method: 'card', amount: d('200'), reference: 'AUT-1' },
          { method: 'cash', amount: d('100.0') },
        ],
        expectedTotal: d('252.4'),
      }),
    ).toBe(confirmHash());
  });

  it('ids en mayúsculas, referencias con espacios y la misma hora en otra zona dan el mismo hash', () => {
    expect(
      confirmHash({
        actorId: ACTOR.toUpperCase(),
        items: [
          {
            variantId: VARIANT.toUpperCase(),
            quantity: d('2'),
            discount: { type: 'percent', value: d('10') },
          },
        ],
        payments: [
          { method: 'card', amount: d('200.00'), reference: '  AUT-1 ' },
          { method: 'cash', amount: d('100.00'), reference: null },
        ],
        clientCreatedAt: '2026-12-28T18:00:00Z',
      }),
    ).toBe(confirmHash());
  });

  it('el supervisor no entra en el hash', () => {
    const withSupervisor = {
      ...command(),
      supervisor: { username: 'gerente', pin: '135790' },
    };
    const payload = saleConfirmPayload(withSupervisor);
    expect(JSON.stringify(payload)).not.toContain('135790');
    expect(JSON.stringify(payload)).not.toContain('gerente');
    expect(commerceHash('sale_confirm', payload)).toBe(confirmHash());
  });

  it('actorId sí entra: otro usuario con el mismo cuerpo da otro hash', () => {
    expect(confirmHash({ actorId: OTHER })).not.toBe(confirmHash());
  });

  it('el orden de partidas y pagos cuenta (orden de la petición)', () => {
    const c = command();
    expect(confirmHash({ payments: [...c.payments].reverse() })).not.toBe(
      confirmHash(),
    );
  });

  it('cualquier cambio de importe, descuento, total o dispositivo cambia el hash', () => {
    const base = confirmHash();
    expect(confirmHash({ expectedTotal: d('252.41') })).not.toBe(base);
    expect(
      confirmHash({ globalDiscount: { type: 'amount', value: d('1') } }),
    ).not.toBe(base);
    expect(confirmHash({ deviceId: OTHER })).not.toBe(base);
    expect(confirmHash({ clientCreatedAt: null })).not.toBe(base);
  });

  it('los demás comandos: ids en minúsculas, importes sin ceros y textos con trim', () => {
    expect(
      cashSessionOpenPayload({
        actorId: ACTOR.toUpperCase(),
        cashRegisterId: OTHER.toUpperCase(),
        openingFloat: d('500.00'),
      }),
    ).toEqual({ actorId: ACTOR, cashRegisterId: OTHER, openingFloat: '500' });
    expect(
      cashSessionClosePayload({
        actorId: ACTOR,
        sessionId: OTHER,
        countedCash: d('590.50'),
        notes: ' faltan ',
      }),
    ).toEqual({
      actorId: ACTOR,
      sessionId: OTHER,
      countedCash: '590.5',
      notes: 'faltan',
      reason: null,
    });
    expect(
      cashMovementPayload({
        actorId: ACTOR,
        sessionId: OTHER,
        type: 'out',
        amount: d('150.00'),
        reason: ' Pago a proveedor ',
      }),
    ).toEqual({
      actorId: ACTOR,
      sessionId: OTHER,
      type: 'out',
      amount: '150',
      reason: 'Pago a proveedor',
    });
    expect(
      paymentDecisionPayload({ actorId: ACTOR, paymentId: OTHER }),
    ).toEqual({ actorId: ACTOR, paymentId: OTHER, reason: null });
    expect(
      saleCancelPayload({ actorId: ACTOR, saleId: OTHER, reason: ' Error ' }),
    ).toEqual({ actorId: ACTOR, saleId: OTHER, reason: 'Error' });
  });

  it('reembolsos: estables, con trim, y distintos por forma, referencia y notas', () => {
    const base = {
      actorId: ACTOR.toUpperCase(),
      refundId: OTHER.toUpperCase(),
      method: 'transfer' as const,
      reference: ' SPEI 0042 ',
    };
    expect(refundCompletePayload(base)).toEqual({
      actorId: ACTOR,
      refundId: OTHER,
      method: 'transfer',
      reference: 'SPEI 0042',
      notes: null,
    });
    const hash = (payload: object) => commerceHash('refund_complete', payload);
    const first = hash(refundCompletePayload(base));
    expect(
      hash(refundCompletePayload({ ...base, reference: 'SPEI 0042' })),
    ).toBe(first);
    for (const changed of [
      { ...base, method: 'cash' as const },
      { ...base, reference: 'SPEI 0043' },
      { ...base, notes: 'Devuelto a otra cuenta' },
    ]) {
      expect(hash(refundCompletePayload(changed))).not.toBe(first);
    }
    expect(
      refundRejectPayload({ actorId: ACTOR, refundId: OTHER, reason: ' No ' }),
    ).toEqual({ actorId: ACTOR, refundId: OTHER, reason: 'No' });
    expect(
      commerceHash(
        'refund_reject',
        refundRejectPayload({ actorId: ACTOR, refundId: OTHER, reason: 'No' }),
      ),
    ).not.toBe(
      commerceHash(
        'refund_complete',
        refundRejectPayload({ actorId: ACTOR, refundId: OTHER, reason: 'No' }),
      ),
    );
  });
});
