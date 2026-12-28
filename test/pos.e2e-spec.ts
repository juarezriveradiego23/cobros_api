import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createTestApp } from './support/app.js';
import { bearer, tokenFor, unitId } from './support/catalog.js';
import {
  createOrganization,
  createTestPrisma,
  createUser,
  uniqueSuffix,
  type TestOrganization,
} from './support/fixtures.js';
import { expectReconciled, onHand, stockIn } from './support/inventory.js';
import {
  commerceCounts,
  createCashRegister,
  createPaymentMethods,
  createSellable,
  openSession,
} from './support/sales.js';

// POS: ajustes, formas de pago, búsqueda, por código y cotización (design
// §15.1, §18.2).
describe('POS: búsqueda y cotización (e2e)', () => {
  let app: INestApplication<App>;
  let server: App;
  let prisma: PrismaClient;
  let org: TestOrganization;
  let otherOrg: TestOrganization;
  let adminToken: string;
  let cashierToken: string;
  let idleToken: string;
  let otherToken: string;
  let warehouseId: string;
  let pza: string;
  let kg: string;
  const tag = uniqueSuffix();
  let coca: { id: string; sku: string };
  let noPrice: { id: string; sku: string };
  let inactive: { id: string; sku: string };
  let a1: { id: string; sku: string };
  let a2: { id: string; sku: string };
  let a3: { id: string; sku: string };

  const get = (path: string, t = cashierToken) =>
    request(server).get(`/api/v1${path}`).set(bearer(t));
  const quote = (body: Record<string, unknown>, t = cashierToken) =>
    request(server).post('/api/v1/pos/quote').set(bearer(t)).send(body);
  const caseA = () => ({
    items: [
      {
        variantId: a1.id,
        quantity: '2',
        discount: { type: 'percent', value: '10' },
      },
      { variantId: a2.id, quantity: '1.250' },
      {
        variantId: a3.id,
        quantity: '3',
        discount: { type: 'amount', value: '5.00' },
      },
    ],
    globalDiscount: { type: 'percent', value: '5' },
  });

  beforeAll(async () => {
    app = await createTestApp();
    server = app.getHttpServer();
    prisma = createTestPrisma();
    org = await createOrganization(prisma);
    otherOrg = await createOrganization(prisma);
    await createPaymentMethods(prisma, org);
    const admin = await createUser(prisma, {
      organization: org,
      roles: ['admin'],
    });
    const cashier = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const idle = await createUser(prisma, {
      organization: org,
      roles: ['cashier'],
    });
    const otherAdmin = await createUser(prisma, {
      organization: otherOrg,
      roles: ['admin'],
    });
    adminToken = await tokenFor(server, org, admin);
    cashierToken = await tokenFor(server, org, cashier);
    idleToken = await tokenFor(server, org, idle);
    otherToken = await tokenFor(server, otherOrg, otherAdmin);
    pza = await unitId(prisma, org.id, 'pza');
    kg = await unitId(prisma, org.id, 'kg');
    const register = await createCashRegister(prisma, org);
    warehouseId = register.warehouseId;
    await openSession(server, cashierToken, register.id);
    await openSession(
      server,
      adminToken,
      (await createCashRegister(prisma, org)).id,
    );

    coca = await createSellable(server, adminToken, pza, {
      name: `Coca ${tag} cola`,
      price: '18.50',
      sku: `COCA-${tag}`.toUpperCase(),
      barcodes: [`75010${tag}`],
    });
    noPrice = await createSellable(server, adminToken, pza, {
      name: `Coca ${tag} sin precio`,
      price: null,
    });
    inactive = await createSellable(server, adminToken, pza, {
      name: `Coca ${tag} inactiva`,
      sku: `INAC-${tag}`.toUpperCase(),
    });
    await prisma.productVariant.update({
      where: { id: inactive.id },
      data: { isActive: false },
    });
    await stockIn(server, adminToken, warehouseId, [
      { variantId: coca.id, quantity: '5', unitCost: '10.0000' },
    ]);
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
  });

  afterAll(async () => {
    await expectReconciled(prisma, org.id);
    await app.close();
    await prisma.$disconnect();
  });

  it('GET /pos/settings y GET /payment-methods', async () => {
    const settings = await get('/pos/settings').expect(200);
    expect(settings.body).toEqual({
      allowNegativeStock: false,
      discountLimitPercent: '10.00',
      canAuthorizeDiscount: false,
    });
    const admin = await get('/pos/settings', adminToken).expect(200);
    expect(admin.body.canAuthorizeDiscount).toBe(true);
    await prisma.paymentMethod.update({
      where: {
        organizationId_code: { organizationId: org.id, code: 'transfer' },
      },
      data: { isActive: false },
    });
    const methods = await get('/payment-methods').expect(200);
    expect(methods.body).toEqual([
      { code: 'cash', name: 'Efectivo' },
      { code: 'card', name: 'Tarjeta' },
    ]);
    await prisma.paymentMethod.update({
      where: {
        organizationId_code: { organizationId: org.id, code: 'transfer' },
      },
      data: { isActive: true },
    });
  });

  describe('GET /pos/variants', () => {
    it('busca por nombre con precio, existencia del almacén de la sesión y código principal', async () => {
      const res = await get(`/pos/variants?search=coca%20${tag}%20cola`).expect(
        200,
      );
      expect(res.body).toMatchObject({ page: 1, pageSize: 20, total: 1 });
      expect(res.body.items[0]).toEqual({
        variantId: coca.id,
        sku: coca.sku,
        productName: `Coca ${tag} cola`,
        variantName: expect.any(String),
        unit: {
          code: 'pza',
          symbol: 'pza',
          precision: 0,
          allowsFraction: false,
        },
        primaryBarcode: `75010${tag}`,
        price: '18.50',
        taxProfile: 'IVA_16',
        onHand: '5',
      });
    });

    it('sin precio → price: null; inactivas no salen; espacios a los lados se recortan', async () => {
      const res = await get(`/pos/variants?search=coca%20${tag}`).expect(200);
      const ids = res.body.items.map((v: { variantId: string }) => v.variantId);
      expect(ids).toEqual(expect.arrayContaining([coca.id, noPrice.id]));
      expect(ids).not.toContain(inactive.id);
      const sinPrecio = res.body.items.find(
        (v: { variantId: string }) => v.variantId === noPrice.id,
      );
      expect(sinPrecio).toMatchObject({
        price: null,
        taxProfile: null,
        onHand: '0',
      });
      const padded = await get(
        `/pos/variants?search=%20coca%20${tag}%20`,
      ).expect(200);
      expect(padded.body).toEqual(res.body);
    });

    it('paginación y total; search de 61 caracteres → 400', async () => {
      const res = await get(
        `/pos/variants?search=coca%20${tag}&pageSize=1`,
      ).expect(200);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.total).toBe(2);
      const page2 = await get(
        `/pos/variants?search=coca%20${tag}&pageSize=1&page=2`,
      ).expect(200);
      expect(page2.body.items[0].variantId).not.toBe(
        res.body.items[0].variantId,
      );
      const long = await get(`/pos/variants?search=${'a'.repeat(61)}`).expect(
        400,
      );
      expect(long.body.errorCode).toBe('validation_failed');
      const all = await get('/pos/variants').expect(200);
      expect(all.body.total).toBeGreaterThanOrEqual(5);
    });

    it('sin sesión abierta → 409 cash_session_required; otra organización no ve las variantes', async () => {
      const res = await get('/pos/variants', idleToken).expect(409);
      expect(res.body.errorCode).toBe('cash_session_required');
      await get(`/pos/variants/by-code/${coca.sku}`, idleToken).expect(409);
      const q = await quote(caseA(), idleToken).expect(409);
      expect(q.body.errorCode).toBe('cash_session_required');
      await get('/pos/variants', otherToken).expect(409);
    });
  });

  describe('GET /pos/variants/by-code/:code', () => {
    it('por código de barras y por SKU sin distinguir mayúsculas', async () => {
      const byBarcode = await get(`/pos/variants/by-code/75010${tag}`).expect(
        200,
      );
      expect(byBarcode.body).toMatchObject({
        variantId: coca.id,
        price: '18.50',
        onHand: '5',
      });
      const bySku = await get(
        `/pos/variants/by-code/${coca.sku.toLowerCase()}`,
      ).expect(200);
      expect(bySku.body.variantId).toBe(coca.id);
      const noPriceRes = await get(
        `/pos/variants/by-code/${noPrice.sku}`,
      ).expect(200);
      expect(noPriceRes.body.price).toBeNull();
    });

    it('inactiva, inexistente o fuera de formato → 404 variant_not_found (nunca 400)', async () => {
      for (const code of [
        inactive.sku,
        'NO-EXISTE-123',
        'abc%20def',
        'a%2Fb',
        'A'.repeat(41),
        '%C3%B1and%C3%BA',
      ]) {
        const res = await get(`/pos/variants/by-code/${code}`).expect(404);
        expect(res.body.errorCode).toBe('variant_not_found');
      }
    });
  });

  describe('POST /pos/quote', () => {
    it('caso A: la cotización de §5.5 sin escribir nada; requiresAuthorization según el permiso', async () => {
      const before = await commerceCounts(prisma, org.id);
      const res = await quote(caseA()).expect(200);
      expect(res.body).toMatchObject({
        subtotal: '293.88',
        globalDiscount: { type: 'percent', value: '5.00', amount: '13.28' },
        discountTotal: '41.48',
        taxTotal: '29.12',
        total: '252.40',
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
        maxDiscountPercent: '20.83',
        discountLimitPercent: '10.00',
        requiresAuthorization: true,
        allowNegativeStock: false,
      });
      expect(res.body.lines).toEqual([
        expect.objectContaining({
          line: 1,
          variantId: a1.id,
          sku: a1.sku,
          unit: { code: 'pza', symbol: 'pza', precision: 0 },
          quantity: '2',
          unitPrice: '116.00',
          taxProfile: 'IVA_16',
          taxRate: '0.16',
          grossAmount: '232.00',
          lineDiscount: { type: 'percent', value: '10.00', amount: '23.20' },
          globalDiscountAmount: '10.44',
          totalAmount: '198.36',
          baseAmount: '171.00',
          taxAmount: '27.36',
          onHand: '0',
          stockWarning: true,
        }),
        expect.objectContaining({
          line: 2,
          unit: { code: 'kg', symbol: 'kg', precision: 3 },
          quantity: '1.250',
          grossAmount: '31.88',
          lineDiscount: null,
          globalDiscountAmount: '1.59',
          totalAmount: '30.29',
          baseAmount: '30.29',
          taxAmount: '0.00',
          onHand: '0.000',
          stockWarning: true,
        }),
        expect.objectContaining({
          line: 3,
          grossAmount: '30.00',
          lineDiscount: { type: 'amount', value: '5.00', amount: '5.00' },
          globalDiscountAmount: '1.25',
          totalAmount: '23.75',
          baseAmount: '21.99',
          taxAmount: '1.76',
        }),
      ]);
      const admin = await quote(caseA(), adminToken).expect(200);
      expect(admin.body.requiresAuthorization).toBe(false);
      expect(await commerceCounts(prisma, org.id)).toEqual(before);
      // Sin fila de inventories en el almacén de la sesión: no se crea.
      expect(await onHand(prisma, org.id, a2.id, warehouseId)).toBeNull();
    });

    it('existencia del almacén: sin advertencia si alcanza', async () => {
      const res = await quote({
        items: [{ variantId: coca.id, quantity: '5' }],
      }).expect(200);
      expect(res.body.lines[0]).toMatchObject({
        onHand: '5',
        stockWarning: false,
      });
      expect(res.body.requiresAuthorization).toBe(false);
      const more = await quote({
        items: [{ variantId: coca.id, quantity: '6' }],
      }).expect(200);
      expect(more.body.lines[0].stockWarning).toBe(true);
    });

    it('variante de otra organización → 400 invalid_variant con su partida', async () => {
      const foreignUnit = await unitId(prisma, otherOrg.id, 'pza');
      const foreign = await createSellable(server, otherToken, foreignUnit);
      const res = await quote({
        items: [
          { variantId: coca.id, quantity: '1' },
          { variantId: foreign.id, quantity: '1' },
        ],
      }).expect(400);
      expect(res.body).toMatchObject({ errorCode: 'invalid_variant', line: 2 });
    });

    it('errores de catálogo y descuento como en la confirmación', async () => {
      const noPriceRes = await quote({
        items: [{ variantId: noPrice.id, quantity: '1' }],
      }).expect(409);
      expect(noPriceRes.body).toMatchObject({
        errorCode: 'variant_without_price',
        line: 1,
        sku: noPrice.sku,
      });
      const inactiveRes = await quote({
        items: [{ variantId: inactive.id, quantity: '1' }],
      }).expect(400);
      expect(inactiveRes.body).toMatchObject({
        errorCode: 'invalid_variant',
        line: 1,
      });
      const precision = await quote({
        items: [{ variantId: coca.id, quantity: '1.5' }],
      }).expect(400);
      expect(precision.body).toMatchObject({
        errorCode: 'invalid_quantity_precision',
        line: 1,
      });
      const discount = await quote({
        items: [
          {
            variantId: coca.id,
            quantity: '1',
            discount: { type: 'amount', value: '20.00' },
          },
        ],
      }).expect(400);
      expect(discount.body).toMatchObject({
        errorCode: 'invalid_discount',
        line: 1,
      });
      const total = await quote({
        items: [
          {
            variantId: coca.id,
            quantity: '1',
            discount: { type: 'percent', value: '100' },
          },
        ],
      }).expect(400);
      expect(total.body.errorCode).toBe('invalid_sale_total');
      for (const body of [
        { items: [] },
        {
          items: [
            { variantId: coca.id, quantity: '1' },
            { variantId: coca.id.toUpperCase(), quantity: '1' },
          ],
        },
        {
          items: [
            {
              variantId: coca.id,
              quantity: '1',
              discount: { type: 'percent', value: '100.01' },
            },
          ],
        },
        { items: [{ variantId: coca.id, quantity: 1 }] },
        { items: [{ variantId: coca.id, quantity: '1' }], price: '1.00' },
      ]) {
        const bad = await quote(body).expect(400);
        expect(bad.body.errorCode).toBe('validation_failed');
      }
    });
  });
});
