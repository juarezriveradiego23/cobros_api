/** Intentos fallidos de PIN (login y change-pin juntos) antes de bloquear. */
export const MAX_FAILED_PIN_ATTEMPTS = 5;
/** Duración del bloqueo de la cuenta. */
export const LOCKOUT_MINUTES = 15;
/** Ventana en la que se acumulan los intentos fallidos. */
export const FAILURE_WINDOW_MINUTES = 15;

/** Cabecera que marca al cliente web (y sirve de defensa anti-CSRF). */
export const CLIENT_HEADER = 'X-Cobros-Client';
/** Valor de CLIENT_HEADER para Flutter web; cualquier otro es nativo. */
export const WEB_CLIENT = 'web';

/** Cookie del refresh token web con AUTH_COOKIE_SECURE=true. */
export const REFRESH_COOKIE_SECURE_NAME = '__Secure-cobros_rt';
/** Cookie del refresh token web con AUTH_COOKIE_SECURE=false. */
export const REFRESH_COOKIE_NAME = 'cobros_rt';
/** El navegador solo manda la cookie a los endpoints de autenticación. */
export const REFRESH_COOKIE_PATH = '/api/v1/auth';
