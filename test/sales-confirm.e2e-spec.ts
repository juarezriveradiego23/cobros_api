import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { SaleDetail } from '../src/modules/sales/sales.types.js';
import { createTestApp } from './support/app.js';
import { bearer, tokenFor, unitId } from './support/catalog.js';
import {
  countAudit,
  createOrganization,
  createTestPrisma,
  createUser,
  type TestOrganization,
} from './support/fixtures.js';
import {
  expectReconciled,
  newKey,
  onHand,
  stockIn,
} from './support/inventory.js';
import {
  commerceCounts,
  confirmSale,
  createCashRegister,
  createPaymentMethods,
  createSellable,
  openSession,
  priceVariant,
  saleBody,
} from './support/sales.js';

// Confirmar una venta (design §6.1, §7.4, §18.2; criterios 5, 6, 10, 11, 13,
// 17, 23 y 24).
describe('Ventas: confirmar (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let adminToken: string;
  let warehouseId: string;
  let pza: string;
  let kg: string;
  let a1: { id: string; sku: string; productId: string };
  let a2: { id: string; sku: string; productId: string };
  let a3: { id: string; sku: string; productId: string };
  let exact: { id: string; sku: string; productId: string };

  const caseAItems = () => [
    {
      variantId: a1.id,
      quantity: '2',
      discount: { type: 'percent' as const, value: '10' },
    },
    { variantId: a2.id, quantity: '1.250' },
    {
      variantId: a3.id,
      quantity: '3',
      discount: { type: 'amount' as const, value: '5.00' },
    },
  ];
  const caseA = (
    payments = [{ method: 'cash' as const, amount: '300.00' }],
    expectedTotal = '252.40',
  ) =>
    saleBody(caseAItems(), payments, expectedTotal, {
      globalDiscount: { type: 'percent', value: '5' },
    });
  /** Una partida de 252.40 sin descuentos. */
  const exactBody = (
    payments: {
      method: 'cash' | 'card' | 'transfer';
      amount: string;
      reference?: string;
    }[],
    expectedTotal = '252.40',
  ) =>
    saleBody([{ variantId: exact.id, quantity: '1' }], payments, expectedTotal);
  const get = (path: string, t: string) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));

  /** Usuario con su caja y su sesión abierta. */
  async function seller(
    roles: ('admin' | 'manager' | 'cashier')[] = ['cashier'],
    openingFloat = '0.00',
  ) {
    const user = await createUser(prisma, { organization: org, roles });
    const token = await tokenFor(server, org, user);
    const register = await createCashRegister(prisma, org);
    const session = await openSession(server, token, register.id, openingFloat);
    return { user, token, register, session };
  }
  const expectedCash = async (token: string) =>
    (await get('/cash-sessions/current', token).expect(200)).body
      .expectedCash as string;

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    await createPaymentMethods(prisma, org);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    adminToken = await tokenFor(server, org, admin);
    pza = await unitId(prisma, org.id, 'pza');
    kg = await unitId(prisma, org.id, 'kg');
    warehouseId = (await createCashRegister(prisma, org)).warehouseId;
    a1 = await createSellable(server, adminToken, pza, {
      price: '116.00',
      taxProfile: 'IVA_16',
    });
    a2 = await createSellable(server, adminToken, kg, {
      price: '25.50',
      taxProfile: 'IVA_0',
    });
    a3 = await createSellable(server, adminToken, pza, {
      price: '10.00',
      taxProfile: 'IVA_8',
    });
    exact = await createSellable(server, adminToken, pza, {
      price: '252.40',
      taxProfile: 'IVA_16',
    });
    await stockIn(server, adminToken, warehouseId, [
      { variantId: a1.id, quantity: '100', unitCost: '80.0000' },
      { variantId: a2.id, quantity: '100', unitCost: '15.0000' },
      { variantId: a3.id, quantity: '100', unitCost: '6.0000' },
      { variantId: exact.id, quantity: '100', unitCost: '150.0000' },
    ]);
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('criterio 5: el caso A queda guardado con sus partidas, desglose de 3 filas y Σ = 252.40', async () => {
    const s = await seller(['admin']);
    const res = await confirmSale(server, s.token, caseA()).expect(201);
    const sale = res.body as SaleDetail;
    expect(sale).toMatchObject({
      status: 'completed',
      origin: 'pos',
      folio: expect.stringMatching(/^MATRIZ-\d{6}$/),
      branch: { id: org.branchId, code: 'matriz' },
      cashRegister: { id: s.register.id },
      cashSession: { id: s.session.id, isOpen: true },
      warehouse: { id: warehouseId },
      cashier: { id: s.user.id, username: s.user.username },
      customer: null,
      subtotal: '293.88',
      globalDiscount: { type: 'percent', value: '5.00', amount: '13.28' },
      discountTotal: '41.48',
      taxTotal: '29.12',
      total: '252.40',
      cashReceived: '300.00',
      changeAmount: '47.60',
      balanceDue: '0.00',
      flags: {
        hasRejectedPayment: false,
        hasPendingTransfer: false,
        hasPendingRefund: false,
      },
      discountAuthorization: {
        authorizedBy: { id: s.user.id },
        maxDiscountPercent: '20.83',
        limitPercent: '10.00',
      },
      cancellation: null,
      ticket: { tradeName: expect.any(String), branchName: expect.any(String) },
      taxDetails: [
        {
          taxProfile: 'IVA_16',
          taxRate: '0.16',
          baseAmount: '171.00',
          taxAmount: '27.36',
        },
        {
          taxProfile: 'IVA_8',
          taxRate: '0.08',
          baseAmount: '21.99',
          taxAmount: '1.76',
        },
        {
          taxProfile: 'IVA_0',
          taxRate: '0.00',
          baseAmount: '30.29',
          taxAmount: '0.00',
        },
      ],
      payments: [
        {
          line: 1,
          method: 'cash',
          methodName: 'Efectivo',
          amount: '252.40',
          tendered: '300.00',
          changeAmount: '47.60',
          reference: null,
          status: 'completed',
        },
      ],
    });
    expect(
      sale.lines.map((l) => [
        l.grossAmount,
        l.lineDiscount?.amount ?? '0.00',
        l.globalDiscountAmount,
        l.totalAmount,
        l.baseAmount,
        l.taxAmount,
      ]),
    ).toEqual([
      ['232.00', '23.20', '10.44', '198.36', '171.00', '27.36'],
      ['31.88', '0.00', '1.59', '30.29', '30.29', '0.00'],
      ['30.00', '5.00', '1.25', '23.75', '21.99', '1.76'],
    ]);
    // Costos con inventory.read_costs (admin): el promedio de la salida.
    expect(sale.lines.map((l) => l.unitCost)).toEqual([
      '80.0000',
      '15.0000',
      '6.0000',
    ]);
    const items = await prisma.saleItem.findMany({
      where: { saleId: sale.id },
    });
    const taxes = await prisma.saleTaxDetail.findMany({
      where: { saleId: sale.id },
    });
    expect(items).toHaveLength(3);
    expect(taxes).toHaveLength(3);
    const sumItems = items.reduce(
      (acc, i) => acc + Number(i.totalAmount) * 100,
      0,
    );
    const sumTaxes = taxes.reduce(
      (acc, t) => acc + (Number(t.baseAmount) + Number(t.taxAmount)) * 100,
      0,
    );
    expect(Math.round(sumItems)).toBe(25240);
    expect(Math.round(sumTaxes)).toBe(25240);
    expect(
      await prisma.saleDiscount.count({ where: { saleId: sale.id } }),
    ).toBe(3);
    expect(await countAudit(prisma, 'sales.completed', sale.id)).toBe(1);
    expect(await countAudit(prisma, 'sales.discount_authorized', sale.id)).toBe(
      1,
    );
    const fetched = await get(`/sales/${sale.id}`, s.token).expect(200);
    expect(fetched.body).toEqual(sale);
    expect(await expectedCash(s.token)).toBe('252.40');
  });

  it('criterio 6: total distinto → 409 total_mismatch con la cotización y nada guardado; el folio no salta', async () => {
    const s = await seller(['admin']);
    const first = await confirmSale(
      server,
      s.token,
      exactBody([{ method: 'card', amount: '252.40', reference: 'AUT-1' }]),
    ).expect(201);
    const before = await commerceCounts(prisma, org.id);
    const res = await confirmSale(
      server,
      s.token,
      caseA(undefined, '252.39'),
    ).expect(409);
    expect(res.body).toMatchObject({
      errorCode: 'total_mismatch',
      total: '252.40',
      quote: {
        total: '252.40',
        subtotal: '293.88',
        requiresAuthorization: false,
      },
    });
    expect(res.body.quote.lines).toHaveLength(3);
    expect(await commerceCounts(prisma, org.id)).toEqual(before);
    const next = await confirmSale(
      server,
      s.token,
      exactBody([{ method: 'card', amount: '252.40', reference: 'AUT-2' }]),
    ).expect(201);
    const n = (folio: string) => Number(folio.split('-').pop());
    expect(n(next.body.folio)).toBe(n(first.body.folio) + 1);
  });

  it('criterio 10: tarjeta 200.00 + efectivo 100.00 → cambio 47.60, efectivo aplicado 52.40 y el esperado sube 52.40', async () => {
    const s = await seller(['cashier'], '500.00');
    const res = await confirmSale(
      server,
      s.token,
      exactBody([
        { method: 'card', amount: '200.00', reference: 'AUT-123456' },
        { method: 'cash', amount: '100.00' },
      ]),
    ).expect(201);
    expect(res.body).toMatchObject({
      total: '252.40',
      changeAmount: '47.60',
      cashReceived: '100.00',
    });
    expect(res.body.payments).toEqual([
      expect.objectContaining({
        line: 1,
        method: 'card',
        amount: '200.00',
        tendered: '200.00',
        changeAmount: '0.00',
        reference: 'AUT-123456',
        status: 'completed',
      }),
      expect.objectContaining({
        line: 2,
        method: 'cash',
        amount: '52.40',
        tendered: '100.00',
        changeAmount: '47.60',
        status: 'completed',
      }),
    ]);
    // Sin inventory.read_costs: sin unitCost.
    expect(res.body.lines[0]).not.toHaveProperty('unitCost');
    expect(await expectedCash(s.token)).toBe('552.40');
    const movement = await prisma.cashMovement.findFirstOrThrow({
      where: { saleId: res.body.id },
    });
    expect(movement).toMatchObject({ type: 'sale' });
    expect(movement.amount.toFixed(2)).toBe('52.40');
    expect(
      await prisma.paymentTransaction.count({
        where: { payment: { saleId: res.body.id } },
      }),
    ).toBe(2);
    // Transferencia: pendiente de verificación y sin movimiento de efectivo.
    const transfer = await confirmSale(
      server,
      s.token,
      exactBody([
        { method: 'transfer', amount: '152.40', reference: 'SPEI 1234567890' },
        { method: 'card', amount: '100.00', reference: 'AUT-9' },
      ]),
    ).expect(201);
    expect(transfer.body.payments[0]).toMatchObject({
      method: 'transfer',
      status: 'pending_verification',
    });
    expect(transfer.body.flags).toEqual({
      hasRejectedPayment: false,
      hasPendingTransfer: true,
      hasPendingRefund: false,
    });
    expect(
      await prisma.cashMovement.count({ where: { saleId: transfer.body.id } }),
    ).toBe(0);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'sales.completed', entityId: transfer.body.id },
    });
    expect(JSON.stringify(audit.metadata)).not.toContain('SPEI 1234567890');
    expect(audit.metadata).toMatchObject({
      payments: [
        { method: 'transfer', reference: '•••7890' },
        { method: 'card', reference: '•••UT-9' },
      ],
    });
  });

  it('criterio 11: reglas de pago → 400 sin nada guardado', async () => {
    const s = await seller(['cashier']);
    const before = await commerceCounts(prisma, org.id);
    const cases: [
      Parameters<typeof exactBody>[0],
      string,
      Record<string, unknown>?,
    ][] = [
      [
        [
          { method: 'card', amount: '260.00', reference: 'AUT-1' },
          { method: 'cash', amount: '10.00' },
        ],
        'non_cash_overpayment',
      ],
      [
        [{ method: 'cash', amount: '250.00' }],
        'insufficient_payment',
        { missing: '2.40' },
      ],
      [
        [
          { method: 'card', amount: '252.40', reference: 'AUT-1' },
          { method: 'cash', amount: '20.00' },
        ],
        'cash_not_needed',
      ],
      [
        [
          { method: 'cash', amount: '200.00' },
          { method: 'cash', amount: '100.00' },
        ],
        'validation_failed',
      ],
      [
        Array.from({ length: 6 }, () => ({
          method: 'card' as const,
          amount: '50.00',
          reference: 'AUT-1',
        })),
        'validation_failed',
      ],
      [
        [
          { method: 'cash', amount: '100.00' },
          { method: 'card', amount: '200.00', reference: '4111111111111111' },
        ],
        'card_data_not_allowed',
        { paymentLine: 2 },
      ],
      [
        [{ method: 'cash', amount: '300.00', reference: 'X' }],
        'validation_failed',
        { paymentLine: 1 },
      ],
      [
        [{ method: 'card', amount: '252.40' }],
        'validation_failed',
        { paymentLine: 1 },
      ],
      [
        [{ method: 'transfer', amount: '252.40' }],
        'validation_failed',
        { paymentLine: 1 },
      ],
    ];
    for (const [payments, errorCode, extra] of cases) {
      const res = await confirmSale(
        server,
        s.token,
        exactBody(payments),
      ).expect(400);
      expect(res.body).toMatchObject({ errorCode, ...extra });
    }
    // Una referencia de tarjeta de 16 dígitos que no pasa Luhn sí se acepta.
    expect(await commerceCounts(prisma, org.id)).toEqual(before);
    await confirmSale(
      server,
      s.token,
      exactBody([
        { method: 'card', amount: '252.40', reference: '4111111111111112' },
      ]),
    ).expect(201);
  });

  it('forma de pago desactivada → 400 invalid_payment_method { paymentLine: 2 } sin nada guardado', async () => {
    const s = await seller(['cashier']);
    await prisma.paymentMethod.update({
      where: {
        organizationId_code: { organizationId: org.id, code: 'transfer' },
      },
      data: { isActive: false },
    });
    try {
      const before = await commerceCounts(prisma, org.id);
      const res = await confirmSale(
        server,
        s.token,
        exactBody([
          { method: 'cash', amount: '100.00' },
          { method: 'transfer', amount: '152.40', reference: 'REF-1' },
        ]),
      ).expect(400);
      expect(res.body).toMatchObject({
        errorCode: 'invalid_payment_method',
        paymentLine: 2,
        message: 'La forma de pago no está disponible',
      });
      expect(await commerceCounts(prisma, org.id)).toEqual(before);
    } finally {
      await prisma.paymentMethod.update({
        where: {
          organizationId_code: { organizationId: org.id, code: 'transfer' },
        },
        data: { isActive: true },
      });
    }
  });

  it('criterio 13: dos partidas → dos movimientos sale con el folio en el kardex', async () => {
    const s = await seller(['admin']);
    const before = await onHand(prisma, org.id, a1.id, warehouseId);
    const res = await confirmSale(
      server,
      s.token,
      saleBody(
        [
          { variantId: a1.id, quantity: '2' },
          { variantId: a3.id, quantity: '1' },
        ],
        [{ method: 'card', amount: '242.00', reference: 'AUT-2' }],
        '242.00',
      ),
    ).expect(201);
    const movements = await prisma.inventoryMovement.findMany({
      where: { saleId: res.body.id },
      orderBy: { variantId: 'asc' },
    });
    expect(movements).toHaveLength(2);
    expect(
      movements.every((m) => m.type === 'sale' && m.quantity.lessThan(0)),
    ).toBe(true);
    expect(await onHand(prisma, org.id, a1.id, warehouseId)).toBe(
      (Number(before) - 2).toFixed(3),
    );
    const kardex = await get(
      `/inventory/variants/${a1.id}/warehouses/${warehouseId}/kardex?order=desc`,
      adminToken,
    ).expect(200);
    expect(kardex.body.items[0]).toMatchObject({
      type: 'sale',
      direction: 'outbound',
      quantity: '-2',
      document: { type: 'sale', id: res.body.id, folio: res.body.folio },
    });
  });

  describe('criterio 17: idempotencia', () => {
    it('en serie: la repetición responde lo mismo con Idempotent-Replayed y no duplica nada', async () => {
      const s = await seller(['cashier']);
      const key = newKey();
      const body = exactBody([{ method: 'cash', amount: '300.00' }]);
      const first = await confirmSale(server, s.token, body, key).expect(201);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      const before = await commerceCounts(prisma, org.id);
      const again = await confirmSale(
        server,
        s.token,
        body,
        key.toUpperCase(),
      ).expect(201);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body).toEqual(first.body);
      expect(await commerceCounts(prisma, org.id)).toEqual(before);
      expect(await countAudit(prisma, 'sales.completed', first.body.id)).toBe(
        1,
      );
      // Otro cuerpo con la misma clave → 409.
      const other = await confirmSale(
        server,
        s.token,
        exactBody([{ method: 'cash', amount: '260.00' }]),
        key,
      ).expect(409);
      expect(other.body.errorCode).toBe('idempotency_key_reused');
      // Otro usuario con la misma clave y el mismo cuerpo → 409.
      const t = await seller(['cashier']);
      const foreign = await confirmSale(server, t.token, body, key).expect(409);
      expect(foreign.body.errorCode).toBe('idempotency_key_reused');
      // La repetición responde aunque la sesión ya esté cerrada.
      await request(server)
        .post(`/api/v1/cash-sessions/${s.session.id}/close`)
        .set(bearer(s.token))
        .set('Idempotency-Key', newKey())
        .send({ countedCash: '252.40' })
        .expect(200);
      const late = await confirmSale(server, s.token, body, key).expect(201);
      expect(late.headers['idempotent-replayed']).toBe('true');
      expect(late.body.id).toBe(first.body.id);
      expect(late.body.cashSession.isOpen).toBe(false);
    });

    it('en paralelo: una venta, un pago, un movimiento de inventario y un movimiento de efectivo', async () => {
      const s = await seller(['cashier']);
      const key = newKey();
      const body = exactBody([{ method: 'cash', amount: '300.00' }]);
      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          confirmSale(server, s.token, body, key),
        ),
      );
      expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
      const ids = new Set(results.map((r) => r.body.id));
      expect(ids.size).toBe(1);
      expect(
        results.filter((r) => r.headers['idempotent-replayed'] === 'true'),
      ).toHaveLength(3);
      const saleId = results[0].body.id as string;
      expect(
        await prisma.sale.count({ where: { cashSessionId: s.session.id } }),
      ).toBe(1);
      expect(await prisma.payment.count({ where: { saleId } })).toBe(1);
      expect(await prisma.inventoryMovement.count({ where: { saleId } })).toBe(
        1,
      );
      expect(
        await prisma.cashMovement.count({
          where: { cashSessionId: s.session.id },
        }),
      ).toBe(1);
      expect(await countAudit(prisma, 'sales.completed', saleId)).toBe(1);
    });
  });

  it('criterio 23: sin sesión abierta → 409 cash_session_required', async () => {
    const user = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const token = await tokenFor(server, org, user);
    const before = await commerceCounts(prisma, org.id);
    const res = await confirmSale(
      server,
      token,
      exactBody([{ method: 'cash', amount: '300.00' }]),
    ).expect(409);
    expect(res.body.errorCode).toBe('cash_session_required');
    expect(await commerceCounts(prisma, org.id)).toEqual(before);
  });

  it('validación del cuerpo: clave, partidas, importes, clientCreatedAt y campos de más', async () => {
    const s = await seller(['cashier']);
    await request(server)
      .post('/api/v1/sales')
      .set(bearer(s.token))
      .send(exactBody([{ method: 'cash', amount: '300.00' }]))
      .expect(400);
    for (const body of [
      exactBody([{ method: 'cash', amount: '300.00' }], '252.4O'),
      exactBody([{ method: 'cash', amount: '-1' }]),
      exactBody([{ method: 'bitcoin' as 'cash', amount: '300.00' }]),
      {
        ...exactBody([{ method: 'cash', amount: '300.00' }]),
        clientCreatedAt: '2026-12-28',
      },
      { ...exactBody([{ method: 'cash', amount: '300.00' }]), deviceId: 'x' },
      {
        ...exactBody([{ method: 'cash', amount: '300.00' }]),
        organizationId: org.id,
      },
      {
        ...exactBody([{ method: 'cash', amount: '300.00' }]),
        supervisor: { username: 'ab', pin: '123456' },
      },
      {
        ...exactBody([{ method: 'cash', amount: '300.00' }]),
        supervisor: { username: 'gerente', pin: '12345' },
      },
      saleBody([], [{ method: 'cash', amount: '1.00' }], '1.00'),
    ]) {
      const res = await confirmSale(server, s.token, body).expect(400);
      expect(res.body.errorCode).toBe('validation_failed');
    }
    const ok = await confirmSale(server, s.token, {
      ...exactBody([{ method: 'cash', amount: '300.00' }]),
      clientCreatedAt: '2026-12-28T13:00:53.584-06:00',
      deviceId: '0190F0B4-0000-7000-8000-000000000001',
    }).expect(201);
    expect(ok.body).toMatchObject({
      clientCreatedAt: '2026-12-28T19:00:53.584Z',
      deviceId: '0190f0b4-0000-7000-8000-000000000001',
    });
  });

  it('criterio 24: cambiar precio, nombres y perfil después de vender no cambia la venta', async () => {
    const s = await seller(['admin']);
    const variant = await createSellable(server, adminToken, pza, {
      price: '50.00',
      taxProfile: 'IVA_16',
    });
    await stockIn(server, adminToken, warehouseId, [
      { variantId: variant.id, quantity: '5', unitCost: '20.0000' },
    ]);
    const sold = await confirmSale(
      server,
      s.token,
      saleBody(
        [{ variantId: variant.id, quantity: '1' }],
        [{ method: 'cash', amount: '50.00' }],
        '50.00',
      ),
    ).expect(201);
    await priceVariant(server, adminToken, variant.id, '75.00');
    await request(server)
      .patch(`/api/v1/variants/${variant.id}`)
      .set(bearer(adminToken))
      .send({ name: 'Nombre nuevo' })
      .expect(200);
    await request(server)
      .patch(`/api/v1/products/${variant.productId}`)
      .set(bearer(adminToken))
      .send({ name: 'Producto renombrado', taxProfile: 'IVA_0' })
      .expect(200);
    const after = await get(`/sales/${sold.body.id}`, s.token).expect(200);
    expect(after.body.lines).toEqual(sold.body.lines);
    expect(after.body.lines[0]).toMatchObject({
      sku: variant.sku,
      unitPrice: '50.00',
      taxProfile: 'IVA_16',
      taxRate: '0.16',
      baseAmount: '43.10',
      taxAmount: '6.90',
      totalAmount: '50.00',
    });
    expect(after.body.taxDetails).toEqual(sold.body.taxDetails);
  });

  it('detalle: otra venta inexistente → 404; id inválido → 400', async () => {
    const s = await seller(['cashier']);
    const res = await get(`/sales/${newKey()}`, s.token).expect(404);
    expect(res.body.errorCode).toBe('sale_not_found');
    await get('/sales/x', s.token).expect(400);
  });
});
