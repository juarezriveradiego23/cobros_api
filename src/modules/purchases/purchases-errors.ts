import { BadRequestException, ConflictException } from '@nestjs/common';

/**
 * Errores de compras y proveedores con su `errorCode` (design §10). Los
 * mensajes que también traduce `CONFLICTS` (src/common/prisma-errors.ts,
 * design §2.10) se exportan para que la tabla y la factory digan lo mismo.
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
