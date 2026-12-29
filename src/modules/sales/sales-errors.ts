import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { SALES_CONCURRENT_UPDATE_MESSAGE } from '../../common/prisma-errors.js';

/**
 * Errores de ventas, caja y pagos con su `errorCode` (design §14). Los que
 * llevan detalles (`line`, `paymentLine`, `sku`, `missing`, …) usan el cuerpo
 * completo del inventario: `{ statusCode, error, message, errorCode, ...detalles }`.
 * Los de partida, precisión, existencia y almacén se reutilizan de
 * `inventory-errors.ts`; el del supervisor, de `supervisor-auth.service.ts`.
 */

export {
  insufficientStock,
  invalidBranch,
  invalidQuantityPrecision,
  invalidVariant,
  invalidWarehouse,
} from '../inventory/inventory-errors.js';
export { invalidSupervisorCredentials } from '../auth/supervisor-auth.service.js';
export { validationFailed } from '../catalog/catalog-errors.js';

const withLine = (line: number | undefined) =>
  line === undefined ? {} : { line };

const badRequest = (
  errorCode: string,
  message: string,
  details: Record<string, unknown> = {},
) =>
  new BadRequestException(
    {
      statusCode: 400,
      error: 'Bad Request',
      message,
      errorCode,
      ...details,
    },
    { errorCode },
  );

const conflict = (
  errorCode: string,
  message: string,
  details: Record<string, unknown> = {},
) =>
  new ConflictException(
    {
      statusCode: 409,
      error: 'Conflict',
      message,
      errorCode,
      ...details,
    },
    { errorCode },
  );

const forbidden = (
  errorCode: string,
  message: string,
  details: Record<string, unknown> = {},
) =>
  new ForbiddenException(
    {
      statusCode: 403,
      error: 'Forbidden',
      message,
      errorCode,
      ...details,
    },
    { errorCode },
  );

const notFound = (errorCode: string, message: string) =>
  new NotFoundException(message, { errorCode });

// Generales.

export const permissionDenied = () =>
  new ForbiddenException('No tienes permiso para esta operación', {
    errorCode: 'permission_denied',
  });

export const concurrentUpdate = () =>
  new ConflictException(SALES_CONCURRENT_UPDATE_MESSAGE, {
    errorCode: 'concurrent_update',
  });

export const idempotencyKeyReused = () =>
  new ConflictException(
    'Esa clave de idempotencia ya se usó en otra operación',
    { errorCode: 'idempotency_key_reused' },
  );

// Confirmar.

export const cashSessionRequired = () =>
  conflict(
    'cash_session_required',
    'No tienes una caja abierta; abre una caja para vender',
  );

export const cashSessionClosed = () =>
  conflict('cash_session_closed', 'La sesión de caja ya está cerrada');

export const variantWithoutPrice = (line: number, sku: string) =>
  conflict(
    'variant_without_price',
    `Partida ${line} (${sku}): la variante no tiene precio; no se puede vender`,
    { line, sku },
  );

export const invalidDiscount = (message: string, line?: number) =>
  badRequest('invalid_discount', message, withLine(line));

export const invalidSaleTotal = (message: string) =>
  badRequest('invalid_sale_total', message);

/** `total`: el del servidor; `quote`: la cotización completa (§5.5). */
export const totalMismatch = (total: string, quote: unknown) =>
  conflict(
    'total_mismatch',
    `El total cambió; el total actual es ${total}. Revisa la venta y vuelve a cobrar`,
    { total, quote },
  );

export const discountAuthorizationRequired = (
  maxDiscountPercent: string,
  limitPercent: string,
) =>
  forbidden(
    'discount_authorization_required',
    `El descuento (${maxDiscountPercent} %) supera el límite de ${limitPercent} %; pide la autorización de un supervisor`,
    { maxDiscountPercent, limitPercent },
  );

// Pagos al confirmar.

export const insufficientPayment = (missing: string) =>
  badRequest(
    'insufficient_payment',
    `Los pagos no cubren el total; faltan ${missing}`,
    { missing },
  );

export const nonCashOverpayment = () =>
  badRequest(
    'non_cash_overpayment',
    'Los pagos con tarjeta o transferencia superan el total; solo el efectivo da cambio',
  );

export const cashNotNeeded = () =>
  badRequest(
    'cash_not_needed',
    'Los otros pagos ya cubren el total; quita el pago en efectivo',
  );

export const cardDataNotAllowed = (paymentLine: number) =>
  badRequest(
    'card_data_not_allowed',
    `Pago ${paymentLine}: la referencia parece un número de tarjeta; captura solo el número de autorización`,
    { paymentLine },
  );

export const invalidPaymentMethod = (paymentLine: number) =>
  badRequest('invalid_payment_method', 'La forma de pago no está disponible', {
    paymentLine,
  });

// Cancelar.

export const saleNotFound = () =>
  notFound('sale_not_found', 'La venta no existe');

export const cancelAuthorizationRequired = () =>
  forbidden(
    'cancel_authorization_required',
    'Cancelar una venta requiere la autorización de un supervisor',
  );

export const saleAlreadyCancelled = () =>
  conflict('sale_already_cancelled', 'La venta ya está cancelada');

// Pagos.

export const paymentNotFound = () =>
  notFound('payment_not_found', 'El pago no existe');

export const invalidPaymentState = (status: string) =>
  conflict(
    'invalid_payment_state',
    'El pago ya no está pendiente de verificación',
    { status },
  );

// Reembolsos.

export const refundNotFound = () =>
  notFound('refund_not_found', 'El reembolso no existe');

export const invalidRefundState = (status: string) =>
  conflict('invalid_refund_state', 'El reembolso ya no está pendiente', {
    status,
  });

// Cajas.

export const cashRegisterNotFound = () =>
  notFound('cash_register_not_found', 'La caja no existe');

export const cashRegisterCodeTaken = () =>
  conflict('cash_register_code_taken', 'Ya existe una caja con ese código');

export const cashRegisterInUse = () =>
  conflict(
    'cash_register_in_use',
    'La caja tiene una sesión abierta; ciérrala primero',
  );

export const cashRegisterInactive = () =>
  conflict('cash_register_inactive', 'La caja está desactivada');

/** Reactivar una caja cuyo almacén está inactivo (design §8.1, R5). */
export const cashRegisterWarehouseInactive = () =>
  new ConflictException(
    'El almacén de la caja está inactivo; cámbialo antes de reactivarla',
    { errorCode: 'invalid_warehouse' },
  );

// Sesiones.

/** `cashRegisterId` de un cuerpo (abrir sesión) inexistente o de otra organización. */
export const invalidCashRegister = () =>
  badRequest('invalid_cash_register', 'La caja no existe');

export const cashSessionNotFound = () =>
  notFound('cash_session_not_found', 'La sesión de caja no existe');

export const cashSessionNotOwner = () =>
  forbidden(
    'cash_session_not_owner',
    'Solo el cajero de la sesión puede registrar movimientos de efectivo',
  );

export const cashRegisterBusy = () =>
  conflict('cash_register_busy', 'La caja ya tiene una sesión abierta');

export const cashSessionAlreadyOpen = () =>
  conflict('cash_session_already_open', 'Ya tienes una sesión de caja abierta');

export const insufficientCash = (expectedCash: string) =>
  conflict(
    'insufficient_cash',
    `No hay suficiente efectivo en la caja; el esperado es ${expectedCash}`,
    { expectedCash },
  );

// POS.

/** Código fuera de `POS_LOOKUP_CODE`, inexistente, o variante/producto inactivo. */
export const variantNotFound = () =>
  notFound('variant_not_found', 'No hay una variante activa con ese código');

// Datos del ticket.

export const branchNotFound = () =>
  notFound('branch_not_found', 'La sucursal no existe');
