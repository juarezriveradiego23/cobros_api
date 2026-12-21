import type { AppConfig } from '../config/app-config.js';

export interface CorsPolicy {
  /** En development se permite cualquier puerto de localhost / 127.0.0.1. */
  isDevelopment: boolean;
  /** Orígenes exactos permitidos (CORS_ORIGINS). */
  allowedOrigins: readonly string[];
}

const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

/**
 * Decide si un origen puede llamar a la API desde el navegador.
 * Las peticiones sin cabecera Origin (curl, apps nativas) no pasan por CORS.
 */
export function isOriginAllowed(
  origin: string | undefined,
  policy: CorsPolicy,
): boolean {
  if (!origin) {
    return true;
  }
  if (policy.allowedOrigins.includes(origin)) {
    return true;
  }
  return policy.isDevelopment && LOCAL_ORIGIN.test(origin);
}

/**
 * Política de orígenes a partir de la configuración. La usan CORS
 * (configureApp) y la comprobación de Origin de /auth para el cliente web,
 * para que la regla viva en un solo sitio: fuera de development solo cuentan
 * los CORS_ORIGINS exactos; en development cualquier origen local es de
 * confianza.
 */
export function corsPolicyFrom(config: AppConfig): CorsPolicy {
  return {
    isDevelopment: config.isDevelopment,
    allowedOrigins: config.get('CORS_ORIGINS'),
  };
}
