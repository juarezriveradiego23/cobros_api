import request from 'supertest';
import type { App } from 'supertest/types.js';

type Response = request.Response;

/** Origen permitido en las e2e (CORS_ORIGINS de vitest.config.e2e.ts). */
export const WEB_ORIGIN = 'http://localhost:8080';

/** Nombre de la cookie del refresh con AUTH_COOKIE_SECURE=true (test.env). */
export const REFRESH_COOKIE = '__Secure-cobros_rt';

export interface LoginCredentials {
  organizationCode: string;
  username: string;
  pin: string;
}

/** POST /auth/login; con `web` agrega X-Cobros-Client: web y Origin permitido. */
export function postLogin(
  server: App,
  credentials: LoginCredentials,
  { web = false }: { web?: boolean } = {},
) {
  const req = request(server).post('/api/v1/auth/login').send(credentials);
  return web
    ? req.set('X-Cobros-Client', 'web').set('Origin', WEB_ORIGIN)
    : req;
}

/** Login nativo que debe salir bien; devuelve el cuerpo (tokens y `user`). */
export async function loginNative(
  server: App,
  credentials: LoginCredentials,
): Promise<{
  accessToken: string;
  refreshToken: string;
  user: Record<string, unknown>;
}> {
  const res = await postLogin(server, credentials).expect(200);
  return res.body;
}

/** Valor de la cookie del refresh en `Set-Cookie`, o `undefined`. */
export function refreshCookieFrom(res: Response): string | undefined {
  const header = res.headers['set-cookie'] as unknown as string[] | undefined;
  const line = header?.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  const value = line?.split(';')[0].slice(REFRESH_COOKIE.length + 1);
  return value ? value : undefined;
}

/** La línea `Set-Cookie` de la cookie del refresh, o `undefined`. */
export function refreshCookieLine(res: Response): string | undefined {
  const header = res.headers['set-cookie'] as unknown as string[] | undefined;
  return header?.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
}
