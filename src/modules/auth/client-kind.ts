import { CLIENT_HEADER, WEB_CLIENT } from './auth.constants.js';

export type ClientKind = 'web' | 'native';

/**
 * `web` solo con la cabecera `X-Cobros-Client: web`; cualquier otro valor, o
 * su ausencia, es nativo. Solo importa en login, refresh, logout y
 * change-pin.
 */
export function resolveClientKind(req: {
  headers: Record<string, string | string[] | undefined>;
}): ClientKind {
  return req.headers[CLIENT_HEADER.toLowerCase()] === WEB_CLIENT
    ? 'web'
    : 'native';
}
