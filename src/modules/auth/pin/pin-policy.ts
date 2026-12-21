/** Exactamente 6 dígitos ASCII (string, para conservar ceros a la izquierda). */
export const PIN_PATTERN = /^\d{6}$/;

const DIGITS = '0123456789';

/**
 * Los 20 PIN que se rechazan aunque tengan el formato correcto: los 10 de seis
 * dígitos iguales y las 10 secuencias consecutivas ascendentes y descendentes.
 */
export const WEAK_PINS: ReadonlySet<string> = new Set([
  ...DIGITS.split('').map((digit) => digit.repeat(6)),
  ...[0, 1, 2, 3, 4].flatMap((start) => {
    const ascending = DIGITS.slice(start, start + 6);
    return [ascending, ascending.split('').reverse().join('')];
  }),
]);

/**
 * Política de PIN. Se aplica al PIN temporal (alta y restablecimiento) y al PIN
 * nuevo de change-pin; nunca al login. Devuelve `null` si el PIN es válido o
 * el motivo del rechazo en español.
 */
export class PinPolicy {
  static validate(pin: string): string | null {
    if (!PIN_PATTERN.test(pin)) {
      return 'El PIN debe tener exactamente 6 dígitos';
    }
    if (WEAK_PINS.has(pin)) {
      return 'El PIN no puede ser seis dígitos iguales ni una secuencia consecutiva';
    }
    return null;
  }

  static validateNew(newPin: string, currentPin?: string): string | null {
    const problem = PinPolicy.validate(newPin);
    if (problem) {
      return problem;
    }
    if (currentPin !== undefined && newPin === currentPin) {
      return 'El PIN nuevo debe ser distinto del actual';
    }
    return null;
  }
}
