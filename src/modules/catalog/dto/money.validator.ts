import { registerDecorator, type ValidationOptions } from 'class-validator';
import { parseMoney } from '../domain/money.js';

/**
 * Importe de entrada (design §5.2): texto con hasta 2 decimales, mayor que 0
 * y menor que 10,000,000. Un número JSON (`99.9`) no pasa.
 */
export function IsMoney(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'isMoney',
      target: target.constructor,
      propertyName: propertyName as string,
      options,
      validator: {
        validate: (value: unknown) => parseMoney(value) !== undefined,
        defaultMessage: (args) =>
          `${args?.property ?? 'price'} debe ser un importe con hasta 2 decimales, mayor que 0 y menor que 10,000,000 (texto, p. ej. "99.90")`,
      },
    });
  };
}
