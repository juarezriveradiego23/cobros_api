import { HttpException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import {
  DUPLICATE_SUPPLIER_INVOICE_MESSAGE,
  INVALID_SUPPLIER_MESSAGE,
  SUPPLIER_RFC_TAKEN_MESSAGE,
} from '../modules/purchases/purchases-errors.js';

interface DriverAdapterMeta {
  driverAdapterError?: {
    cause?: { constraint?: { index?: string; fields?: string[] } };
  };
}

/**
 * Nombre de la restricción que violó un P2002/P2003.
 *
 * Con `@prisma/adapter-pg` el error no trae `meta.target`: la restricción
 * viene en `meta.driverAdapterError.cause.constraint.index` (o en `fields`
 * cuando el driver no da el nombre). Por eso los nombres que se mapean están
 * fijados con `map:` en schema.prisma.
 */
export function constraintName(e: unknown): string | undefined {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError)) {
    return undefined;
  }
  const constraint = (e.meta as DriverAdapterMeta | undefined)
    ?.driverAdapterError?.cause?.constraint;
  return constraint?.index ?? constraint?.fields?.join(',');
}

/** Mensaje de `concurrent_update` (también lo usa el catálogo para interbloqueos). */
export const CONCURRENT_UPDATE_MESSAGE =
  'Otro usuario modificó el producto al mismo tiempo; vuelve a intentarlo';

/** Mensaje de `concurrent_update` del inventario (CONFLICTS de inventario e InventoryTx). */
export const STOCK_CONCURRENT_UPDATE_MESSAGE =
  'Otra operación modificó las existencias al mismo tiempo; vuelve a intentarlo';

/** Mensaje de `concurrent_update` de ventas, caja y pagos (CONFLICTS de ventas y CommerceTx). */
export const SALES_CONCURRENT_UPDATE_MESSAGE =
  'Otra operación modificó la venta o la caja al mismo tiempo; vuelve a intentarlo';

const STOCK_CONCURRENT_UPDATE: [number, string, string] = [
  409,
  'concurrent_update',
  STOCK_CONCURRENT_UPDATE_MESSAGE,
];
const INVALID_WAREHOUSE: [number, string, string] = [
  400,
  'invalid_warehouse',
  'El almacén no existe o está inactivo',
];
const INVALID_VARIANT: [number, string, string] = [
  400,
  'invalid_variant',
  'La variante no existe',
];
const REPEATED_VARIANTS: [number, string, string] = [
  400,
  'validation_failed',
  'Hay variantes repetidas en las partidas',
];

const SALES_CONCURRENT_UPDATE: [number, string, string] = [
  409,
  'concurrent_update',
  SALES_CONCURRENT_UPDATE_MESSAGE,
];

const IDEMPOTENCY_KEY_REUSED: [number, string, string] = [
  409,
  'idempotency_key_reused',
  'Esa clave de idempotencia ya se usó en otra operación',
];

const CONFLICTS: Record<
  string,
  [status: number, errorCode: string, message: string]
> = {
  users_org_username_key: [
    409,
    'username_taken',
    'Ya existe un usuario con ese nombre en la organización',
  ],
  employees_org_employee_number_key: [
    409,
    'employee_number_taken',
    'Ya existe un trabajador con ese número de empleado',
  ],
  user_roles_org_role_fkey: [400, 'invalid_role', 'Algún rol no existe'],
  employees_org_branch_fkey: [400, 'invalid_branch', 'La sucursal no existe'],
  // Catálogo.
  product_variants_org_sku_key: [
    409,
    'sku_taken',
    'Ya existe una variante con ese SKU en la organización',
  ],
  barcodes_org_code_key: [
    409,
    'barcode_taken',
    'Ese código de barras ya está asignado a otra variante',
  ],
  categories_org_parent_name_key: [
    409,
    'category_name_taken',
    'Ya existe una categoría con ese nombre en el mismo nivel',
  ],
  categories_org_root_name_key: [
    409,
    'category_name_taken',
    'Ya existe una categoría con ese nombre en el mismo nivel',
  ],
  brands_org_name_key: [
    409,
    'brand_name_taken',
    'Ya existe una marca con ese nombre',
  ],
  units_org_code_key: [
    409,
    'unit_code_taken',
    'Ya existe una unidad con ese código',
  ],
  // Índices parciales que los bloqueos deberían hacer imposibles de violar.
  product_prices_one_current_key: [
    409,
    'concurrent_update',
    CONCURRENT_UPDATE_MESSAGE,
  ],
  barcodes_one_primary_key: [
    409,
    'concurrent_update',
    CONCURRENT_UPDATE_MESSAGE,
  ],
  product_images_one_primary_key: [
    409,
    'concurrent_update',
    CONCURRENT_UPDATE_MESSAGE,
  ],
  products_org_category_fkey: [
    400,
    'invalid_category',
    'La categoría no existe o está inactiva',
  ],
  products_org_brand_fkey: [
    400,
    'invalid_brand',
    'La marca no existe o está inactiva',
  ],
  products_org_unit_fkey: [
    400,
    'invalid_unit',
    'La unidad no existe o está inactiva',
  ],
  categories_org_parent_fkey: [
    400,
    'invalid_category_parent',
    'La categoría padre no es válida: no existe',
  ],
  // Inventario (design §9.5).
  warehouses_organization_id_code_key: [
    409,
    'warehouse_code_taken',
    'Ya existe un almacén con ese código',
  ],
  // No es de existencias: lleva su propio mensaje.
  warehouses_branch_id_key: [
    409,
    'concurrent_update',
    'Otro usuario cambió el almacén predeterminado al mismo tiempo; vuelve a intentarlo',
  ],
  warehouses_organization_id_branch_id_fkey: [
    400,
    'invalid_branch',
    'La sucursal no existe',
  ],
  inventory_operations_pkey: IDEMPOTENCY_KEY_REUSED,
  inventory_operations_adjustment_kind_key: STOCK_CONCURRENT_UPDATE,
  inventory_operations_transfer_kind_key: STOCK_CONCURRENT_UPDATE,
  inventories_org_variant_warehouse_key: STOCK_CONCURRENT_UPDATE,
  inventory_movements_kardex_key: STOCK_CONCURRENT_UPDATE,
  inventory_movements_adjustment_variant_key: STOCK_CONCURRENT_UPDATE,
  inventory_movements_transfer_variant_type_key: STOCK_CONCURRENT_UPDATE,
  // Dos resoluciones del mismo par salida/entrada: faltó un bloqueo.
  inventory_cost_resolutions_pair_key: STOCK_CONCURRENT_UPDATE,
  stock_adjustments_org_folio_key: STOCK_CONCURRENT_UPDATE,
  stock_transfers_org_folio_key: STOCK_CONCURRENT_UPDATE,
  stock_adjustment_items_adjustment_variant_key: REPEATED_VARIANTS,
  stock_transfer_items_transfer_variant_key: REPEATED_VARIANTS,
  inventories_org_warehouse_fkey: INVALID_WAREHOUSE,
  stock_adjustments_org_warehouse_fkey: INVALID_WAREHOUSE,
  stock_transfers_org_source_fkey: INVALID_WAREHOUSE,
  stock_transfers_org_destination_fkey: INVALID_WAREHOUSE,
  inventories_org_variant_fkey: INVALID_VARIANT,
  stock_adjustment_items_org_variant_fkey: INVALID_VARIANT,
  stock_transfer_items_org_variant_fkey: INVALID_VARIANT,
  // Ventas, pagos y cajas (design §11.1).
  cash_registers_org_code_key: [
    409,
    'cash_register_code_taken',
    'Ya existe una caja con ese código',
  ],
  cash_sessions_one_open_per_register_key: [
    409,
    'cash_register_busy',
    'La caja ya tiene una sesión abierta',
  ],
  cash_sessions_one_open_per_cashier_key: [
    409,
    'cash_session_already_open',
    'Ya tienes una sesión de caja abierta',
  ],
  commerce_operations_pkey: IDEMPOTENCY_KEY_REUSED,
  sales_org_operation_key: IDEMPOTENCY_KEY_REUSED,
  // Únicos que los bloqueos deberían hacer imposibles de violar.
  commerce_operations_sale_kind_key: SALES_CONCURRENT_UPDATE,
  commerce_operations_session_kind_key: SALES_CONCURRENT_UPDATE,
  commerce_operations_cash_movement_key: SALES_CONCURRENT_UPDATE,
  commerce_operations_payment_key: SALES_CONCURRENT_UPDATE,
  commerce_operations_refund_key: SALES_CONCURRENT_UPDATE,
  sales_org_folio_key: SALES_CONCURRENT_UPDATE,
  sales_org_branch_folio_number_key: SALES_CONCURRENT_UPDATE,
  inventory_movements_sale_variant_type_key: SALES_CONCURRENT_UPDATE,
  cash_movements_sale_type_key: SALES_CONCURRENT_UPDATE,
  payments_one_cash_key: SALES_CONCURRENT_UPDATE,
  sale_discounts_one_global_key: SALES_CONCURRENT_UPDATE,
  cash_registers_org_branch_fkey: [
    400,
    'invalid_branch',
    'La sucursal no existe o está inactiva',
  ],
  cash_registers_org_branch_warehouse_fkey: [
    400,
    'invalid_warehouse',
    'El almacén no existe, está inactivo o es de otra sucursal',
  ],
  payments_org_method_fkey: [
    400,
    'invalid_payment_method',
    'La forma de pago no está disponible',
  ],
  sale_items_sale_variant_key: REPEATED_VARIANTS,
  sale_items_org_variant_fkey: INVALID_VARIANT,
  // Compras y proveedores (design §2.10).
  suppliers_org_rfc_key: [
    409,
    'supplier_rfc_taken',
    SUPPLIER_RFC_TAKEN_MESSAGE,
  ],
  goods_receipts_supplier_invoice_key: [
    409,
    'duplicate_supplier_invoice',
    DUPLICATE_SUPPLIER_INVOICE_MESSAGE,
  ],
  purchase_items_order_variant_key: REPEATED_VARIANTS,
  purchase_items_org_variant_fkey: INVALID_VARIANT,
  purchase_items_org_product_fkey: INVALID_VARIANT,
  purchase_orders_org_supplier_fkey: [
    400,
    'invalid_supplier',
    INVALID_SUPPLIER_MESSAGE,
  ],
  purchase_orders_org_branch_warehouse_fkey: INVALID_WAREHOUSE,
  purchase_orders_org_branch_fkey: INVALID_WAREHOUSE,
  // Únicos que los bloqueos deberían hacer imposibles de violar.
  purchase_orders_org_folio_key: STOCK_CONCURRENT_UPDATE,
  goods_receipts_org_folio_key: STOCK_CONCURRENT_UPDATE,
  inventory_movements_goods_receipt_variant_key: STOCK_CONCURRENT_UPDATE,
  inventory_operations_goods_receipt_key: STOCK_CONCURRENT_UPDATE,
  goods_receipt_items_receipt_item_key: STOCK_CONCURRENT_UPDATE,
};

/**
 * Traduce una violación de restricción conocida a su respuesta HTTP.
 * Devuelve `undefined` si la restricción no está en la tabla: quien llama
 * debe relanzar el error original (500 y log `error`).
 */
export function mapConstraintError(e: unknown): HttpException | undefined {
  const name = constraintName(e);
  const conflict = name === undefined ? undefined : CONFLICTS[name];
  if (!conflict) {
    return undefined;
  }
  const [status, errorCode, message] = conflict;
  return new HttpException(message, status, { errorCode });
}
