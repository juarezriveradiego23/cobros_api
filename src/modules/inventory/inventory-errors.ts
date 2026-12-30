import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

/**
 * Errores del inventario con su `errorCode` (design §9.5). Los que
 * identifican una partida llevan el cuerpo completo
 * `{ statusCode, error, message, errorCode, line, sku, available? }`; sin
 * `line` (el mínimo, o un llamador que no numera partidas) el mensaje empieza
 * por el SKU.
 */

/** "Partida {n} ({sku}): " o "{sku}: " si no hay partida. */
const itemPrefix = (line: number | undefined, sku: string) =>
  line === undefined ? `${sku}: ` : `Partida ${line} (${sku}): `;

const withLine = (line: number | undefined) =>
  line === undefined ? {} : { line };

export const invalidVariant = (line?: number) => {
  const message =
    line === undefined
      ? 'La variante no existe'
      : `La partida ${line}: la variante no existe`;
  return new BadRequestException(
    {
      statusCode: 400,
      error: 'Bad Request',
      message,
      errorCode: 'invalid_variant',
      ...withLine(line),
    },
    { errorCode: 'invalid_variant' },
  );
};

/** 400 si llegó en un cuerpo y no existe; 409 si está inactivo al aplicar o enviar. */
export const invalidWarehouse = (status: 400 | 409) => {
  const message = 'El almacén no existe o está inactivo';
  const options = { errorCode: 'invalid_warehouse' };
  return status === 400
    ? new BadRequestException(message, options)
    : new ConflictException(message, options);
};

export const invalidQuantityPrecision = (
  line: number | undefined,
  sku: string,
  unitSymbol: string,
  precision: number,
) =>
  new BadRequestException(
    {
      statusCode: 400,
      error: 'Bad Request',
      message: `${itemPrefix(line, sku)}la unidad ${unitSymbol} admite hasta ${precision} decimales`,
      errorCode: 'invalid_quantity_precision',
      ...withLine(line),
      sku,
    },
    { errorCode: 'invalid_quantity_precision' },
  );

/** `available` ya formateado con la precisión de la unidad (`formatQuantity`). */
export const insufficientStock = (
  line: number | undefined,
  sku: string,
  available: string,
) =>
  new ConflictException(
    {
      statusCode: 409,
      error: 'Conflict',
      message: `${itemPrefix(line, sku)}no hay existencia suficiente; disponible ${available}`,
      errorCode: 'insufficient_stock',
      ...withLine(line),
      sku,
      available,
    },
    { errorCode: 'insufficient_stock' },
  );

export const unitCostRequired = (line: number | undefined, sku: string) =>
  new ConflictException(
    {
      statusCode: 409,
      error: 'Conflict',
      message: `${itemPrefix(line, sku)}captura el costo unitario; la variante no tiene costo promedio en este almacén`,
      errorCode: 'unit_cost_required',
      ...withLine(line),
      sku,
    },
    { errorCode: 'unit_cost_required' },
  );

export const initialStockExists = (line: number | undefined, sku: string) =>
  new ConflictException(
    {
      statusCode: 409,
      error: 'Conflict',
      message: `${itemPrefix(line, sku)}la variante ya tiene movimientos en este almacén; usa un ajuste de corrección`,
      errorCode: 'initial_stock_exists',
      ...withLine(line),
      sku,
    },
    { errorCode: 'initial_stock_exists' },
  );

export const warehouseNotFound = () =>
  new NotFoundException('El almacén no existe', {
    errorCode: 'warehouse_not_found',
  });

export const invalidBranch = () =>
  new BadRequestException('La sucursal no existe o está inactiva', {
    errorCode: 'invalid_branch',
  });

/** `PATCH /warehouses/:id { isDefault: true }` sobre un almacén inactivo (design §5.7). */
export const inactiveDefaultWarehouse = () =>
  new ConflictException(
    'No se puede marcar como predeterminado un almacén inactivo; reactívalo primero',
    { errorCode: 'invalid_warehouse' },
  );

export const warehouseIsDefault = () =>
  new ConflictException(
    'No se puede desactivar el almacén predeterminado; marca otro primero',
    { errorCode: 'warehouse_is_default' },
  );

export const warehouseHasStock = () =>
  new ConflictException(
    'El almacén tiene existencias o reservas; déjalas en cero antes de desactivarlo',
    { errorCode: 'warehouse_has_stock' },
  );

export const warehouseHasOpenTransfers = () =>
  new ConflictException(
    'El almacén tiene transferencias enviadas sin recibir',
    { errorCode: 'warehouse_has_open_transfers' },
  );

export const warehouseHasOpenPurchaseOrders = () =>
  new ConflictException(
    'El almacén tiene órdenes de compra autorizadas sin recibir completas',
    { errorCode: 'warehouse_has_open_purchase_orders' },
  );
export const warehouseInUse = () =>
  new ConflictException(
    'Una caja activa usa este almacén; cámbiale el almacén o desactívala primero',
    { errorCode: 'warehouse_in_use' },
  );

export const adjustmentNotFound = () =>
  new NotFoundException('El ajuste no existe', {
    errorCode: 'adjustment_not_found',
  });

export const transferNotFound = () =>
  new NotFoundException('La transferencia no existe', {
    errorCode: 'transfer_not_found',
  });

export const invalidTransferWarehouses = () =>
  new BadRequestException(
    'El almacén de origen y el de destino deben ser distintos',
    { errorCode: 'invalid_transfer_warehouses' },
  );

/** Estado de un documento en los mensajes. */
const STATUS_LABELS: Record<string, string> = {
  draft: 'en borrador',
  applied: 'aplicado',
  sent: 'enviado',
  received: 'recibido',
  cancelled: 'cancelado',
};

export const invalidDocumentState = (status: string) =>
  new ConflictException(
    `El documento está ${STATUS_LABELS[status] ?? status} y no admite esta operación`,
    { errorCode: 'invalid_document_state' },
  );

export const idempotencyKeyReused = () =>
  new ConflictException(
    'Esa clave de idempotencia ya se usó en otra operación',
    { errorCode: 'idempotency_key_reused' },
  );
