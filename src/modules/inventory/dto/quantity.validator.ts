import { registerDecorator, type ValidationOptions } from 'class-validator';
import { parseUnitCost } from '../domain/costing.js';
import { parseQuantity } from '../domain/quantity.js';

/**
 * Cantidad de entrada (design §5.1): texto con hasta 7 enteros, mayor que 0
 * (o igual, con `allowZero`) y hasta 9,999,999.999. Un número JSON (`5`) no
 * pasa. La precisión de la unidad la valida el servicio.
 */
export function IsQuantity(
  options: { allowZero?: boolean } = {},
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  const bound = options.allowZero ? 'mayor o igual que 0' : 'mayor que 0';
  return (target, propertyName) => {
    registerDecorator({
      name: 'isQuantity',
      target: target.constructor,
      propertyName: propertyName as string,
      options: validationOptions,
      validator: {
        validate: (value: unknown) =>
          parseQuantity(value, options) !== undefined,
        defaultMessage: (args) =>
          `${args?.property ?? 'quantity'} debe ser una cantidad en texto, ${bound} y hasta 9,999,999.999 (p. ej. "1.250")`,
      },
    });
  };
}

/** Costo unitario capturado (design §5.2): texto de 0 a 9,999,999.9999 con hasta 4 decimales. */
export function IsUnitCost(
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'isUnitCost',
      target: target.constructor,
      propertyName: propertyName as string,
      options: validationOptions,
      validator: {
        validate: (value: unknown) => parseUnitCost(value) !== undefined,
        defaultMessage: (args) =>
          `${args?.property ?? 'unitCost'} debe ser un costo en texto con hasta 4 decimales, de 0 a 9,999,999.9999 (p. ej. "12.5000")`,
      },
    });
  };
}

/** Selector para @ArrayUnique: id en minúsculas; un elemento sin id (o que no es objeto) nunca cuenta como repetido. */
export const idOf =
  (field: string) =>
  (item: unknown): unknown => {
    const value =
      typeof item === 'object' && item !== null
        ? (item as Record<string, unknown>)[field]
        : undefined;
    return typeof value === 'string' ? value.toLowerCase() : Symbol(field);
  };
