import { registerDecorator, type ValidationOptions } from 'class-validator';
import { parseUnitCost } from '../../inventory/domain/costing.js';

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYY-MM-DD` que además es un día del calendario (`2026-02-30` no). */
export function isDateOnly(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const match = DATE_ONLY.exec(value);
  if (!match) {
    return false;
  }
  const [year, month, day] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** Fecha de día (design de compras §5.1): `YYYY-MM-DD` y fecha real. */
export function IsDateOnly(
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'isDateOnly',
      target: target.constructor,
      propertyName: propertyName as string,
      options: validationOptions,
      validator: {
        validate: (value: unknown) => isDateOnly(value),
        defaultMessage: (args) =>
          `${args?.property ?? 'fecha'} debe ser una fecha YYYY-MM-DD válida`,
      },
    });
  };
}

/**
 * Costo de compra (design de compras §5.1): `parseUnitCost` (texto, hasta 4
 * decimales, ≤ 9,999,999.9999) y mayor que 0.
 */
export function IsPurchaseCost(
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'isPurchaseCost',
      target: target.constructor,
      propertyName: propertyName as string,
      options: validationOptions,
      validator: {
        validate: (value: unknown) =>
          parseUnitCost(value)?.greaterThan(0) === true,
        defaultMessage: (args) =>
          `${args?.property ?? 'unitCost'} debe ser un costo en texto mayor que 0 con hasta 4 decimales y hasta 9,999,999.9999 (p. ej. "12.5000")`,
      },
    });
  };
}

/**
 * Sobre `creditDays`: solo se admite con `paymentTerms: 'credit'` explícito
 * (design de compras §5.1). Con `cash` o sin `paymentTerms` → 400.
 */
export function RequiresCreditTerms(
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'requiresCreditTerms',
      target: target.constructor,
      propertyName: propertyName as string,
      options: validationOptions,
      validator: {
        validate: (value: unknown, args) => {
          if (value === undefined || value === null) {
            return true;
          }
          const body = args?.object as { paymentTerms?: unknown } | undefined;
          return body?.paymentTerms === 'credit';
        },
        defaultMessage: () =>
          'Indica paymentTerms credit para capturar días de crédito',
      },
    });
  };
}
