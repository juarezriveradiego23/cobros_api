import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import type { ProductDetail } from '../../src/modules/catalog/catalog.types.js';
import { loginNative } from './auth.js';
import {
  uniqueSuffix,
  type TestOrganization,
  type TestUser,
} from './fixtures.js';

/** Unidades del seed (design §5.8). */
const SEED_UNITS: Record<
  string,
  {
    name: string;
    symbol: string;
    allowsFraction: boolean;
    precision: number;
    satUnitKey: string;
  }
> = {
  pza: {
    name: 'Pieza',
    symbol: 'pza',
    allowsFraction: false,
    precision: 0,
    satUnitKey: 'H87',
  },
  kg: {
    name: 'Kilogramo',
    symbol: 'kg',
    allowsFraction: true,
    precision: 3,
    satUnitKey: 'KGM',
  },
  g: {
    name: 'Gramo',
    symbol: 'g',
    allowsFraction: false,
    precision: 0,
    satUnitKey: 'GRM',
  },
  l: {
    name: 'Litro',
    symbol: 'l',
    allowsFraction: true,
    precision: 3,
    satUnitKey: 'LTR',
  },
  ml: {
    name: 'Mililitro',
    symbol: 'ml',
    allowsFraction: false,
    precision: 0,
    satUnitKey: 'MLT',
  },
  m: {
    name: 'Metro',
    symbol: 'm',
    allowsFraction: true,
    precision: 3,
    satUnitKey: 'MTR',
  },
  caja: {
    name: 'Caja',
    symbol: 'caja',
    allowsFraction: false,
    precision: 0,
    satUnitKey: 'XBX',
  },
  paq: {
    name: 'Paquete',
    symbol: 'paq',
    allowsFraction: false,
    precision: 0,
    satUnitKey: 'XPK',
  },
};

/**
 * Id de la unidad `code` de la organización. Si todavía no existe (el seed de
 * unidades llega con el seed del catálogo), la crea con los valores de §5.8.
 */
export async function unitId(
  prisma: PrismaClient,
  organizationId: string,
  code = 'pza',
): Promise<string> {
  const values = SEED_UNITS[code];
  if (!values) {
    throw new Error(`Unidad de seed desconocida: ${code}`);
  }
  const unit = await prisma.unit.upsert({
    where: { organizationId_code: { organizationId, code } },
    create: { organizationId, code, ...values },
    update: {},
    select: { id: true },
  });
  return unit.id;
}

/** Access token de un login nativo. */
export async function tokenFor(
  server: App,
  organization: TestOrganization,
  user: TestUser,
): Promise<string> {
  const session = await loginNative(server, {
    organizationCode: organization.code,
    username: user.username,
    pin: user.pin,
  });
  return session.accessToken;
}

export const bearer = (token: string) => ({
  Authorization: `Bearer ${token}`,
});

/**
 * `POST /products` que debe responder 201. `overrides` debe traer `unitId`;
 * el nombre por defecto es único.
 */
export async function createProduct(
  server: App,
  token: string,
  overrides: Record<string, unknown> & { unitId: string },
): Promise<ProductDetail> {
  const res = await request(server)
    .post('/api/v1/products')
    .set(bearer(token))
    .send({ name: `Producto ${uniqueSuffix()}`, ...overrides });
  if (res.status !== 201) {
    throw new Error(
      `createProduct esperaba 201 y recibió ${res.status}: ${JSON.stringify(res.body)}`,
    );
  }
  return res.body as ProductDetail;
}

const bytes = (...parts: (number[] | string)[]) =>
  Buffer.from(
    parts.flatMap((part) =>
      typeof part === 'string' ? [...Buffer.from(part, 'latin1')] : part,
    ),
  );

const padded = (data: Buffer, size = 64) =>
  Buffer.concat([data, Buffer.alloc(Math.max(0, size - data.length))]);

/** Buffers mínimos con firma válida (no son imágenes decodificables). */
export const tinyJpeg = () =>
  padded(bytes([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10], 'JFIF', [0x00]));
export const tinyPng = () =>
  padded(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
export const tinyWebp = () =>
  padded(bytes('RIFF', [0x24, 0, 0, 0], 'WEBPVP8 '));

/** JPEG (por firma) de exactamente `size` bytes. */
export const bigFile = (size: number) => {
  const head = tinyJpeg();
  return Buffer.concat([
    head,
    Buffer.alloc(Math.max(0, size - head.length)),
  ]).subarray(0, size);
};
