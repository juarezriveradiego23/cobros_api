import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { SupplierDetail } from '../../src/modules/purchases/purchases.types.js';
import { bearer } from './catalog.js';
import { uniqueSuffix } from './fixtures.js';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * RFC válido (RN-36) y casi seguro único: letras y homoclave salen de bytes
 * aleatorios, la fecha es 01-01-01. Persona moral (12) o física (13).
 */
export function uniqueRfc(kind: 'moral' | 'fisica' = 'moral'): string {
  const hex = uniqueSuffix() + uniqueSuffix();
  const letter = (i: number) =>
    LETTERS[parseInt(hex.slice(i * 2, i * 2 + 2), 16) % LETTERS.length];
  const prefix = Array.from({ length: kind === 'moral' ? 3 : 4 }, (_, i) =>
    letter(i),
  ).join('');
  return `${prefix}010101${letter(4)}${letter(5)}${parseInt(hex.slice(12, 14), 16) % 10}`;
}

/**
 * `POST /suppliers` que debe responder 201. Sin `overrides` crea un
 * proveedor con razón social única, sin RFC y sin contactos.
 */
export async function createSupplier(
  server: App,
  token: string,
  overrides: Record<string, unknown> = {},
): Promise<SupplierDetail> {
  const res = await request(server)
    .post('/api/v1/suppliers')
    .set(bearer(token))
    .send({ legalName: `Proveedor ${uniqueSuffix()}`, ...overrides });
  if (res.status !== 201) {
    throw new Error(
      `createSupplier esperaba 201 y recibió ${res.status}: ${JSON.stringify(res.body)}`,
    );
  }
  return res.body as SupplierDetail;
}
