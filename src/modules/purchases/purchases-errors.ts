import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

/**
 * Errores de compras y proveedores con su `errorCode` (design §10). Los
 * mensajes que también traduce `CONFLICTS` (src/common/prisma-errors.ts,
 * design §2.10) se exportan para que la tabla y la factory digan lo mismo.
 * Los de partida llevan `line` (y `sku` si se conoce) en el cuerpo, con el
 * formato de `inventory-errors.ts`.
 */

export const SUPPLIER_RFC_TAKEN_MESSAGE = 'Ya existe un proveedor con ese RFC';
export const DUPLICATE_SUPPLIER_INVOICE_MESSAGE =
  'Esa factura de ese proveedor ya está registrada';
export const INVALID_SUPPLIER_MESSAGE =
  'El proveedor no existe o está inactivo';

export const supplierRfcTaken = () =>
  new ConflictException(SUPPLIER_RFC_TAKEN_MESSAGE, {
    errorCode: 'supplier_rfc_taken',
  });

/** Con `receiptFolio` (comprobación previa) el mensaje dice en qué recepción está. */
export const duplicateSupplierInvoice = (receiptFolio?: string) =>
  receiptFolio === undefined
    ? new ConflictException(DUPLICATE_SUPPLIER_INVOICE_MESSAGE, {
        errorCode: 'duplicate_supplier_invoice',
      })
    : new ConflictException(
        {
          statusCode: 409,
          error: 'Conflict',
          message: `Esa factura de ese proveedor ya está registrada en la recepción ${receiptFolio}`,
          errorCode: 'duplicate_supplier_invoice',
          receiptFolio,
        },
        { errorCode: 'duplicate_supplier_invoice' },
      );

/** 400 si llegó en un cuerpo (inactivo o ajeno); 409 si está inactivo al autorizar. */
export const invalidSupplier = (status: 400 | 409) => {
  const options = { errorCode: 'invalid_supplier' };
  return status === 400
    ? new BadRequestException(INVALID_SUPPLIER_MESSAGE, options)
    : new ConflictException(INVALID_SUPPLIER_MESSAGE, options);
};

export const supplierNotFound = () =>
  new NotFoundException('El proveedor no existe', {
    errorCode: 'supplier_not_found',
  });

/** `message`: el de `rfcProblem` (formato o fecha). */
export const invalidRfc = (message: string) =>
  new BadRequestException(message, { errorCode: 'invalid_rfc' });

export const purchaseOrderNotFound = () =>
  new NotFoundException('La orden de compra no existe', {
    errorCode: 'purchase_order_not_found',
  });

export const invalidPurchaseItem = (itemId: string) =>
  new BadRequestException(
    {
      statusCode: 400,
      error: 'Bad Request',
      message: `La partida ${itemId} no es de esta orden de compra`,
      errorCode: 'invalid_purchase_item',
      itemId,
    },
    { errorCode: 'invalid_purchase_item' },
  );

/** Mensaje de la calculadora (`invalid_discount` siempre trae partida). */
export const invalidDiscount = (line: number, message: string) =>
  new BadRequestException(
    {
      statusCode: 400,
      error: 'Bad Request',
      message,
      errorCode: 'invalid_discount',
      line,
    },
    { errorCode: 'invalid_discount' },
  );

export const invalidPurchaseTotal = (message: string) =>
  new BadRequestException(message, { errorCode: 'invalid_purchase_total' });

/** Con `line` si lo que se pasa del máximo es una partida. */
export const purchaseAmountOutOfRange = (message: string, line?: number) =>
  new BadRequestException(
    {
      statusCode: 400,
      error: 'Bad Request',
      message,
      errorCode: 'purchase_amount_out_of_range',
      ...(line === undefined ? {} : { line }),
    },
    { errorCode: 'purchase_amount_out_of_range' },
  );

export const purchaseOrderChanged = () =>
  new ConflictException('La orden cambió; revísala antes de autorizar', {
    errorCode: 'purchase_order_changed',
  });

/** `received` y `pending` ya formateados con la precisión de la partida. */
export const receiptExceedsPending = (
  line: number,
  sku: string,
  received: string,
  pending: string,
) =>
  new ConflictException(
    {
      statusCode: 409,
      error: 'Conflict',
      message: `Partida ${line} (${sku}): se reciben ${received} y quedan pendientes ${pending}`,
      errorCode: 'receipt_exceeds_pending',
      line,
      sku,
      pending,
    },
    { errorCode: 'receipt_exceeds_pending' },
  );

/** Variante o producto inactivo: 400 en un cuerpo (borrador, directa), 409 al autorizar. */
export const inactiveVariant = (line: number, sku: string, status: 400 | 409) => {
  const body = {
    statusCode: status,
    error: status === 400 ? 'Bad Request' : 'Conflict',
    message: `Partida ${line} (${sku}): la variante o su producto está inactivo`,
    errorCode: 'invalid_variant',
    line,
    sku,
  };
  const options = { errorCode: 'invalid_variant' };
  return status === 400
    ? new BadRequestException(body, options)
    : new ConflictException(body, options);
};

/** Edición del borrador con un almacén de otra sucursal (D11). */
export const warehouseOfOtherBranch = () =>
  new BadRequestException(
    'El almacén destino debe ser de la misma sucursal de la orden',
    { errorCode: 'invalid_warehouse' },
  );

/** Estado de la orden en los mensajes (design §3). */
const STATUS_LABELS: Record<string, string> = {
  draft: 'en borrador',
  authorized: 'autorizada',
  partially_received: 'parcialmente recibida',
  received: 'recibida',
  closed: 'cerrada',
  cancelled: 'cancelada',
};

export const invalidDocumentState = (status: string) =>
  new ConflictException(
    `La orden de compra está ${STATUS_LABELS[status] ?? status} y no admite esta operación`,
    { errorCode: 'invalid_document_state' },
  );
