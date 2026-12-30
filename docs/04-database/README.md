# 04 - Base de datos

PostgreSQL 18 en Docker (`postgres:18-alpine`), puerto `5433` del host. Acceso con Prisma 7.

## Comandos

```bash
npm run db:up            # levanta postgres y redis
npm run prisma:migrate   # crea/aplica migraciones en desarrollo (prisma migrate dev)
npm run prisma:deploy    # aplica migraciones pendientes sin crear nuevas (prisma migrate deploy)
npm run prisma:generate  # regenera el cliente en src/generated/prisma
npm run prisma:studio    # explorador web de datos
```

## Migraciones

| Migración    | Contenido                                     |
| ------------ | --------------------------------------------- |
| `init_infra` | `CREATE EXTENSION IF NOT EXISTS citext;`      |
| `auth_rbac`  | Organizaciones, usuarios, roles y auditoría (abajo) |
| `catalog`    | `CREATE EXTENSION IF NOT EXISTS pg_trgm;` y las tablas del catálogo de productos (abajo) |
| `inventory`  | Saldos, libro de movimientos, ajustes, transferencias, lotes (sin lógica) e idempotencia; `organizations.allow_negative_stock` y `products.tracks_lots` (abajo) |
| `pos_sales_cash` | Formas de pago, cajas, sesiones y movimientos de efectivo, ventas, partidas, descuentos, desglose de IVA, pagos y sus eventos, reembolsos e idempotencia comercial; datos del ticket y límite de descuento en `organizations`/`branches`; `inventory_movements.sale_id`; sin `inventories_on_hand_check` (abajo) |
| `purchases` | Proveedores y contactos, órdenes de compra con partidas e historial, recepciones y sus partidas; `inventory_movements.goods_receipt_id`, `inventory_operations.purchase_order_id`/`goods_receipt_id` y los tipos `purchase_*` de operación (abajo) |

### Flujo para migraciones con CHECK

Prisma no expresa las restricciones `CHECK`, así que se escriben a mano:

1. `npx prisma migrate dev --create-only --name <nombre>` genera `migration.sql` sin aplicarlo.
2. Se agregan las CHECK al final del archivo, en un bloque `-- CHECK constraints (manuales)`.
3. `npx prisma migrate dev` la aplica. Prisma no introspecciona las CHECK, así que no generan drift.
4. Un segundo `npx prisma migrate dev` debe responder "Already in sync".
5. `npm run prisma:generate` regenera el cliente (Prisma 7 no lo hace en `migrate dev`).

Si la migración ya se aplicó antes de agregar las CHECK, no se edita (cambia su checksum): se crea otra
migración con las CHECK.

## Tablas de `auth_rbac`

Todas las PK son `uuid` v7 generadas por Prisma, salvo `refresh_tokens.id` (SHA-256 del token) y las tablas
puente (`role_permissions`, `user_roles`, PK compuesta). Fechas en `timestamptz(3)`.

| Tabla | Para qué | Restricciones principales |
| --- | --- | --- |
| `organizations` | Empresa; `code` (`citext`) se escribe en el login | `UNIQUE(code)`; `status` `active`/`suspended` |
| `branches` | Sucursales | `UNIQUE(organization_id, code)` |
| `warehouses` | Almacenes de una sucursal | FK `(organization_id, branch_id)`; un solo `is_default` por sucursal (índice parcial) |
| `users` | Usuarios con PIN (hash Argon2id), estado, bloqueo y `session_version` | `users_org_username_key` = `UNIQUE(organization_id, username)` (`citext`) |
| `employees` | Perfil del trabajador, uno por usuario | `UNIQUE(user_id)`; `employees_org_employee_number_key` = `UNIQUE(organization_id, employee_number)`; FK `employees_org_branch_fkey` |
| `roles` | Roles por organización (`is_system` para los del seed) | `UNIQUE(organization_id, code)` |
| `permissions` | Catálogo global (sin `organization_id`); fuente: `src/modules/authz/permissions.ts` | `UNIQUE(code)` |
| `role_permissions` | Matriz rol → permiso | PK `(role_id, permission_id)` |
| `user_roles` | Roles de cada usuario | PK `(user_id, role_id)`; FK `user_roles_org_role_fkey` = `(organization_id, role_id) → roles` |
| `refresh_tokens` | Refresh tokens del paquete `@nestjs/authentication` (hash, familia, uso, revocación) | índices por `family_id`, `user_id`, `family_expires_at` |
| `audit_logs` | Auditoría, solo inserción (sin `updated_at`) | índices `(organization_id, created_at DESC)` y `(organization_id, entity_type, entity_id)` |

**Integridad entre organizaciones.** Toda tabla con `organization_id` e `id` propio lleva
`UNIQUE(organization_id, id)`, y cada referencia a otra entidad de la organización es una FK compuesta
`(organization_id, x_id) → tabla(organization_id, id)`. Así la base de datos rechaza, por ejemplo, un
`user_roles` con el usuario de una organización y el rol de otra, aunque la API tuviera un bug. Esas FK usan
`ON DELETE RESTRICT` (o `CASCADE` donde la fila hija no tiene sentido sola), nunca `SET NULL`, que pondría
`organization_id` en NULL.

**Nombres fijados con `map:`.** Con `@prisma/adapter-pg` el error de Prisma no trae `meta.target`: la
restricción viene en `meta.driverAdapterError.cause.constraint.index`. `src/common/prisma-errors.ts` traduce por
ese nombre, así que estos cuatro se fijan en `schema.prisma` y no deben cambiar:

| Restricción | Error de la API |
| --- | --- |
| `users_org_username_key` | 409 `username_taken` |
| `employees_org_employee_number_key` | 409 `employee_number_taken` |
| `user_roles_org_role_fkey` | 400 `invalid_role` |
| `employees_org_branch_fkey` | 400 `invalid_branch` |

Una restricción que no está en la tabla se relanza (500 y log `error`).

**CHECK manuales** (al final de `migration.sql`): formato de `organizations.code`, `branches.code`,
`roles.code`, `permissions.code`, `audit_logs.action` y `users.username` (en las columnas `citext` la regex se
aplica sobre `::text`); `failed_pin_attempts >= 0`; `session_version >= 1`; `pin_hash LIKE '$argon2id$%'`;
`(status = 'inactive') = (deactivated_at IS NOT NULL)`; largo de `employee_number` entre 1 y 20.

## Tablas de `catalog`

Mismas convenciones que `auth_rbac`: PK `uuid` v7 (salvo `sequences`, PK compuesta), `timestamptz(3)`,
`UNIQUE(organization_id, id)` y FK compuestas `ON DELETE RESTRICT`. Las entidades raíz (`units`, `categories`,
`brands`, `products`, `sequences`) tienen FK directa a `organizations`; las hijas cuelgan del padre por FK
compuesta. `created_by` apunta a `users` por `(organization_id, created_by)`. No hay borrado físico salvo en
`barcodes` y `product_images`. Las ocho tablas que el POS descargará llevan índice `(organization_id, updated_at)`
para el futuro `/sync/pull`; `sequences` no (es estado del servidor).

| Tabla | Para qué | Restricciones principales |
| --- | --- | --- |
| `sequences` | Contadores por organización (`internal_barcode`, `sku`), incrementados con `INSERT … ON CONFLICT DO UPDATE … RETURNING` | PK `(organization_id, code)` |
| `units` | Unidades de medida (`pza`, `kg`, …) con fracción y precisión | `units_org_code_key` = `UNIQUE(organization_id, code)` (`citext`) |
| `categories` | Árbol de categorías (hasta 3 niveles) | `categories_org_parent_name_key` = `UNIQUE(organization_id, parent_id, name)`; `categories_org_root_name_key` = `UNIQUE(organization_id, name) WHERE parent_id IS NULL` (parcial, raíces); FK `categories_org_parent_fkey` |
| `brands` | Marcas | `brands_org_name_key` = `UNIQUE(organization_id, name)` (`citext`) |
| `products` | Producto: nombre, `search_name` normalizado, perfil de IVA (`tax_profile`), claves SAT, IEPS previsto (siempre NULL) | FK `products_org_category_fkey`, `products_org_brand_fkey`, `products_org_unit_fkey`; GIN trigram `products_search_name_trgm_idx` |
| `product_variants` | Variantes con SKU y atributos (`jsonb`, máx. 5) | `product_variants_org_sku_key` = `UNIQUE(organization_id, sku)` (`citext`) |
| `product_prices` | Historial de precios con IVA incluido (`price`, `base`, `tax`, `tax_rate`, `valid_from`/`valid_to`); filas inmutables salvo `valid_to` | `product_prices_one_current_key` = un solo precio vigente por variante (`UNIQUE(variant_id) WHERE valid_to IS NULL`); índice `(organization_id, variant_id, valid_from DESC)` |
| `barcodes` | Códigos de barras de una variante (`captured`/`generated`), distinguen mayúsculas | `barcodes_org_code_key` = `UNIQUE(organization_id, code)`; `barcodes_one_primary_key` = un principal por variante (parcial); GIN trigram `barcodes_code_trgm_idx` |
| `product_images` | Metadatos de imágenes en S3/MinIO (`object_key`, tipo, tamaño, posición) | `UNIQUE(object_key)`; `product_images_one_primary_key` = una principal por producto (parcial) |

Enums: `tax_profile` (`IVA_16`, `IVA_8`, `IVA_0`, `EXENTO`), `ieps_factor` (`tasa`, `cuota`; sin uso en esta
fase), `price_change_reason` (`initial`, `price_changed`, `tax_profile_changed`), `barcode_source`
(`captured`, `generated`).

**CHECK manuales** (al final de `migration.sql`): formato de `sequences.code`, `units.code`, `sku` y
`barcodes.code`; largo de nombres (`units`, `categories`, `brands`, `products`, `product_variants`), `symbol` y
`description`; `allows_fraction ⇔ precision` 1–3 (o 0 sin fracción); claves SAT (`sat_unit_key`
`^[A-Z0-9]{1,3}$`, `sat_product_key` de 8 dígitos); IEPS (`ieps_factor` y `ieps_value` juntos y `>= 0`);
`attributes` arreglo de a lo sumo 5; precio entre 0.01 y 9 999 999.99 con `base + tax = price`; tasa acorde al
perfil (`IVA_0`/`EXENTO` con tasa e IVA 0); `valid_to >= valid_from`; códigos generados `^20[0-9]{11}$`; tipo de
imagen JPEG/PNG/WebP, tamaño `> 0`, `position >= 0` y `object_key` con prefijo `<organization_id>/`;
`categories.parent_id <> id`; `sequences.next_value >= 1`.

## Tablas de `inventory`

Mismas convenciones: PK `uuid` v7 (`uuidv7()` en el SQL de bloqueo), `timestamptz(3)`, `UNIQUE(organization_id,
id)` y FK compuestas `ON DELETE RESTRICT`. Cantidades `Decimal(13, 3)`, costos `Decimal(14, 4)`. Las
restricciones que la API traduce a errores tienen nombre fijo (`map:`), igual que en el catálogo.

| Tabla | Para qué | Restricciones principales |
| --- | --- | --- |
| `inventories` | Saldo por variante y almacén: `on_hand`, `reserved_quantity`, `average_cost`, `minimum_quantity`, `last_movement_seq` | `inventories_org_variant_warehouse_key` = `UNIQUE(organization_id, variant_id, warehouse_id)`; FK `inventories_org_variant_fkey`, `inventories_org_warehouse_fkey`; índices `(organization_id, warehouse_id)` y `(organization_id, updated_at)` |
| `inventory_movements` | Libro de movimientos, **solo inserción**: tipo, cantidad con signo, costo, existencia y promedio resultantes, documento de origen, autor | `inventory_movements_kardex_key` = `UNIQUE(organization_id, variant_id, warehouse_id, sequence)`; `inventory_movements_adjustment_variant_key`; `inventory_movements_transfer_variant_type_key`; FK al saldo por `(organization_id, variant_id, warehouse_id)` |
| `stock_adjustments` / `stock_adjustment_items` | Ajustes (folio `AJ-`, motivo, estado) y sus partidas (dirección, cantidad, contada, esperada, diferencia, costo) | `stock_adjustments_org_folio_key`; `stock_adjustment_items_adjustment_variant_key` (variante sin repetir) |
| `stock_transfers` / `stock_transfer_items` | Transferencias (folio `TR-`, origen, destino, estado) y sus partidas (cantidad, costo enviado, recibida, faltante) | `stock_transfers_org_folio_key`; `stock_transfer_items_transfer_variant_key`; FK `stock_transfers_org_source_fkey` / `_destination_fkey` |
| `stock_lots` | Lotes, sin lógica en esta fase | — |
| `inventory_operations` | Claves de idempotencia: tipo de operación, documento y hash de la petición | PK `inventory_operations_pkey` = `(organization_id, operation_id)`; una operación por documento y tipo (`inventory_operations_adjustment_kind_key`, `inventory_operations_transfer_kind_key`) |
| `inventory_cost_resolutions` | Costo resuelto de una salida de venta sin costo: salida, entrada que la cubrió, cantidad, costo e importe (migración `pendientes_pos`); **solo inserción** | `inventory_cost_resolutions_pair_key` = `UNIQUE(outbound_movement_id, inbound_movement_id)`; FK `inventory_cost_resolutions_outbound_fkey` / `_inbound_fkey` por `(organization_id, variant_id, warehouse_id, *_movement_id)` contra `inventory_movements_stock_ref_key`; índices por organización y salida, y por organización y entrada |

Enums: `inventory_movement_type`, `stock_adjustment_reason`, `stock_adjustment_status`, `stock_transfer_status`,
`stock_direction`, `inventory_operation_kind`.

`inventory_movements` agrega (migración `pendientes_pos`) `inventory_movements_stock_ref_key` = `UNIQUE(organization_id,
variant_id, warehouse_id, id)` y el índice parcial `inventory_movements_cost_pending_idx` `(organization_id,
variant_id, warehouse_id, sequence) WHERE type = 'sale' AND unit_cost IS NULL`.

**Libro inmutable.** El trigger `inventory_movements_no_update_delete` (función `inventory_movements_immutable`)
rechaza todo `UPDATE` y `DELETE` sobre `inventory_movements` con "inventory_movements es de solo inserción". Sin
`ERRCODE` propio: llega a Prisma como error genérico (500). `TRUNCATE` sigue funcionando.

**CHECK manuales** (30, al final de `migration.sql`): en `warehouses`, `warehouses_code_check`
(`^[a-z0-9_-]{1,16}$`) y `warehouses_name_check` (1–60); saldo con `on_hand >= 0`, reservado ≥ 0, costo y mínimo
en rango y `last_movement_seq >= 0`; movimientos con `sequence >= 1`, signo de la cantidad acorde al tipo, costo
obligatorio en entradas y exactamente un documento para ajustes y transferencias (ninguno para los tipos
reservados); folios `^AJ-[0-9]{6,}$` y `^TR-[0-9]{6,}$`, notas 1–500, fechas acordes al estado; partidas con
`line_number` 1–200, cantidad y contada en rango, coherencia de conteo (`difference = counted − expected` y
dirección según el signo), origen ≠ destino y `quantity = received + shortage` al recibir; `request_hash` de 64
caracteres hex y documento acorde al tipo de operación.

## Tablas de `pos_sales_cash`

Migración `20261228203606_pos_sales_cash`. Mismas convenciones: PK `uuid` v7, `organization_id`,
`UNIQUE(organization_id, id)`, FK compuestas `ON DELETE RESTRICT` y `timestamptz(3)`. Importes `Decimal(14, 2)`,
cantidades `Decimal(13, 3)`, costos `Decimal(14, 4)`, porcentajes `Decimal(5, 2)`, tasas `Decimal(5, 4)`. Ninguna
tiene ruta de borrado.

| Tabla | Para qué | Restricciones principales |
| --- | --- | --- |
| `payment_methods` | Formas de pago por organización (`cash`, `card`, `transfer`), sembradas, con `is_active` y `sort_order` | `payment_methods_org_code_key` |
| `cash_registers` | Cajas: código, nombre, sucursal y almacén | `cash_registers_org_code_key`; FK `cash_registers_org_branch_fkey` y `cash_registers_org_branch_warehouse_fkey` (el almacén es de la sucursal) |
| `cash_sessions` | Sesión de caja: cajero, fondo, estado, esperado, contado, diferencia, motivo y notas del cierre | `cash_sessions_one_open_per_register_key` y `cash_sessions_one_open_per_cashier_key` (únicos parciales con `status = 'open'`); `cash_sessions_sale_ref_key` |
| `cash_movements` | Libro del efectivo, solo inserción: `sale`, `sale_cancellation`, `deposit`, `withdrawal` con monto con signo | `cash_movements_sale_type_key`; FK `cash_movements_sale_session_fkey` (el movimiento de una venta es de la sesión de la venta) |
| `sales` | Venta: folio, sesión, caja, sucursal, almacén, cajero, totales, límite y autorizador del descuento, cancelación, `operation_id`, `client_created_at`, `device_id` | `sales_org_folio_key`, `sales_org_branch_folio_number_key`, `sales_org_operation_key`; FK `sales_session_fkey` (caja, sucursal, almacén y cajero = los de la sesión) |
| `sale_items` | Partidas inmutables con fotografía (SKU, nombres, unidad, precio, perfil y tasa), importes y costo de la salida | `sale_items_sale_variant_key`; FK `sale_items_org_variant_fkey` |
| `sale_discounts` | Descuentos pedidos (de partida o global), tipo, valor y monto | `sale_discounts_one_global_key` |
| `sale_tax_details` | Desglose de IVA por perfil | `UNIQUE(sale_id, tax_profile)` |
| `payments` | Pagos: forma, aplicado, entregado, cambio, referencia y estado | `payments_one_cash_key` (un efectivo por venta); FK `payments_org_method_fkey`; `payments_sale_ref_key` |
| `payment_transactions` | Eventos de cada pago, solo inserción (`captured`, `verified`, `rejected`, `voided`, `cancelled`, `refunded`, `refund_requested`, `refund_rejected`) | índice `(organization_id, payment_id, created_at)` |
| `refunds` | Reembolsos de una cancelación (efectivo `completed`, transferencia verificada `pending`) y su resolución: forma (`completion_method`), referencia y notas al completar; fecha, autor y motivo al rechazar | FK `refunds_payment_sale_fkey`, FK de `rejected_by` a `users` |
| `commerce_operations` | Claves de idempotencia de ventas, caja, pagos y reembolsos: tipo, documento y hash | PK `commerce_operations_pkey` = `(organization_id, operation_id)`; `commerce_operations_sale_kind_key`, `_session_kind_key`, `_cash_movement_key`, `_payment_key`, `_refund_key` |

Columnas nuevas: `organizations.trade_name`, `ticket_footer`, `ticket_updated_at`, `discount_limit_percent` (10.00);
`branches.address`, `phone`, `ticket_updated_at`; `inventory_movements.sale_id` (FK
`inventory_movements_org_sale_fkey`, único `inventory_movements_sale_variant_type_key`). `warehouses` agrega
`warehouses_org_branch_id_key` para las FK de cajas y sesiones. Enums nuevos: `cash_session_status`,
`cash_movement_type`, `sale_status`, `sale_origin`, `discount_type`, `discount_scope`, `payment_method_code`,
`payment_status`, `payment_transaction_type`, `refund_status`, `commerce_operation_kind`; `inventory_movement_type`
agrega `sale_cancellation`.

Las restricciones que la API traduce (`CONFLICTS` de `src/common/prisma-errors.ts`):

| Restricción | Error de la API |
| --- | --- |
| `cash_registers_org_code_key` | 409 `cash_register_code_taken` |
| `cash_sessions_one_open_per_register_key` | 409 `cash_register_busy` |
| `cash_sessions_one_open_per_cashier_key` | 409 `cash_session_already_open` |
| `commerce_operations_pkey`, `sales_org_operation_key` | 409 `idempotency_key_reused` |
| `commerce_operations_*_key` (incluye `_refund_key`), `inventory_cost_resolutions_pair_key` (409 `concurrent_update` de inventario), `sales_org_folio_key`, `sales_org_branch_folio_number_key`, `inventory_movements_sale_variant_type_key`, `cash_movements_sale_type_key`, `payments_one_cash_key`, `sale_discounts_one_global_key` | 409 `concurrent_update` (log `error`: faltó un bloqueo) |
| `cash_registers_org_branch_fkey` | 400 `invalid_branch` |
| `cash_registers_org_branch_warehouse_fkey` | 400 `invalid_warehouse` |
| `payments_org_method_fkey` | 400 `invalid_payment_method` |
| `sale_items_sale_variant_key` | 400 `validation_failed` (variantes repetidas) |
| `sale_items_org_variant_fkey` | 400 `invalid_variant` |

**CHECK manuales** (al final de `migration.sql`):
- **Cambian**: se quita `inventories_on_hand_check` (existencias negativas por ventas); `sequences_code_check` admite
  `sale:<branch_id>`; `inventory_movements_quantity_sign_check`, `_cost_check` y `_source_check` agregan
  `sale_cancellation` (entrada que puede ir sin costo) y exigen `sale_id` en `sale` y `sale_cancellation`.
- `organizations`: `trade_name` 1–80, `ticket_footer` 1–300 y ≤ 5 renglones, `discount_limit_percent` 0–100;
  `branches`: `address` 1–200, `phone` `^[0-9 +()-]{1,20}$`.
- `payment_methods.name` 1–40; `cash_registers`: `code` `^[a-z0-9_-]{1,16}$`, `name` 1–60, `is_active ⇔
  deactivated_at IS NULL`.
- `cash_sessions`: fondo y contado 0–9 999 999.99; abierta sin datos de cierre, cerrada con todos y `difference =
  counted_cash − expected_cash`; motivo obligatorio si cerró otro (1–200), notas 1–500.
- `cash_movements`: monto ≠ 0, positivo en `sale`/`deposit` y negativo en `sale_cancellation`/`withdrawal`; las de
  venta con `sale_id` y sin motivo, las manuales con motivo 1–200.
- `sales`: folio `^[A-Z0-9-]{2,32}-[0-9]{6,}$`; `subtotal − discount_total = total`, total 0.01–9 999 999.99,
  `tax_total ≤ total`; 1–200 partidas; `discount_authorized_by` solo con `discount_total > 0`; completada sin datos de
  cancelación y cancelada con todos (motivo 1–200).
- `sale_items`: `gross_amount = round(unit_price × quantity, 2)`, `total = bruto − descuentos`, `base + IVA = total`,
  tasa acorde al perfil.
- `sale_discounts`: `scope = 'line' ⇔ sale_item_id`, porcentaje 0–100 o monto = valor; `sale_tax_details`: tasa acorde
  al perfil.
- `payments`: 1–5 por venta; `tendered = amount + change_amount` y cambio solo en efectivo; referencia prohibida en
  efectivo, `^[A-Za-z0-9-]{1,32}$` en tarjeta y 1–64 en transferencia; estado acorde a la forma.
- `payment_transactions` y `refunds`: monto > 0 y motivo 1–200; `commerce_operations`: hash de 64 hex y documento
  acorde al tipo.

**Migración `pendientes_pos`.** Enums: `refund_status` agrega `rejected`; `payment_status` y
`payment_transaction_type` agregan `refund_rejected`; `commerce_operation_kind` agrega `refund_complete` y
`refund_reject`; nuevo `refund_method` (`transfer`, `cash`). Columnas: `refunds.completion_method`,
`completion_reference`, `completion_notes`, `rejected_at`, `rejected_by`, `rejection_reason`;
`commerce_operations.refund_id`. CHECK (los valores de enum nuevos se comparan con `::text`, porque la migración
corre en una transacción):

- `inventory_cost_resolutions_check`: cantidad 0–9 999 999.999, costo ≥ 0, `amount = round(quantity × unit_cost, 2)`
  y salida ≠ entrada; trigger `inventory_cost_resolutions_no_update_delete` (función
  `inventory_cost_resolutions_immutable`, "inventory_cost_resolutions es de solo inserción").
- `refunds_check` queda en monto > 0 y motivo 1–200; `refunds_state_check`: `pending` sin datos de resolución;
  `completed` con `completed_at/by`, sin rechazo, con `completion_method` (salvo el efectivo de la cancelación) y con
  referencia si fue por transferencia; `rejected` con `rejected_at/by` y motivo 1–200, sin datos de completado.
  `refunds_completion_check`: referencia 1–64 y notas 1–500.
- `payments_status_check`: la transferencia admite además `refunded` y `refund_rejected`.
- `commerce_operations_document_check`: `refund_complete` y `refund_reject` llevan solo `refund_id`.

Las sumas que cruzan filas (Σ partidas = total, Σ desglose = total, Σ pagos aplicados = total, esperado = fondo + Σ
movimientos) las garantiza `SalesService`/`CashSessionsService` en la misma transacción y las prueban las e2e.

## Tablas de `purchases`

Migración `20261229223433_purchases`. Mismas convenciones: PK `uuid` v7, `organization_id`, `UNIQUE(organization_id,
id)`, FK compuestas `ON DELETE RESTRICT` y `timestamptz(3)`. Importes `Decimal(14, 2)`, cantidades `Decimal(13, 3)`,
costos `Decimal(14, 4)`, tasas `Decimal(5, 4)`. Ninguna tiene ruta de borrado. Enums nuevos:
`purchase_order_status` (`draft`, `authorized`, `partially_received`, `received`, `closed`, `cancelled`),
`purchase_order_origin` (`normal`, `direct`), `purchase_payment_terms` (`cash`, `credit`) y `purchase_payment_status`
(`pending`, `partially_paid`, `paid`; hoy siempre `pending`). `inventory_operation_kind` gana `purchase_authorize`,
`purchase_receive`, `purchase_receive_direct`, `purchase_close` y `purchase_cancel`.

| Tabla | Para qué | Restricciones e índices principales |
| --- | --- | --- |
| `suppliers` | Proveedor: razón social, nombre comercial, RFC, contacto, días de crédito, `search_text`, activo | `suppliers_org_rfc_key` = `UNIQUE(organization_id, rfc)` (varios `NULL` no chocan); índice `(organization_id, is_active, legal_name)` y GIN trigram `suppliers_search_text_trgm_idx` |
| `supplier_contacts` | Contactos del proveedor con `position` 1–10; se reemplazan completos al editar | `UNIQUE(supplier_id, position)`; índice `(organization_id, supplier_id)` |
| `purchase_orders` | Orden: folio `OC-`, sucursal, almacén, proveedor, estado, origen, versión, totales y quién y cuándo autorizó, recibió, cerró o canceló | `purchase_orders_org_folio_key`; `purchase_orders_receipt_ref_key` = `UNIQUE(organization_id, id, supplier_id, warehouse_id, branch_id)` (destino de la FK de las recepciones); FK `purchase_orders_org_branch_warehouse_fkey` (el almacén es de la sucursal) y `purchase_orders_org_supplier_fkey`; índices `(organization_id, created_at)`, `(…, status, created_at)`, `(…, supplier_id, created_at)` y `(…, warehouse_id, status)` |
| `purchase_items` | Partidas: fotografía (SKU, nombres, unidad), cantidad, costo, perfil y tasa, descuento, importes, costo al inventario `u`, recibido y no recibido | `UNIQUE(purchase_order_id, line_number)`; `purchase_items_order_variant_key` (variante sin repetir); `purchase_items_receipt_ref_key`; FK `purchase_items_org_variant_fkey` y `purchase_items_org_product_fkey`; índice `(organization_id, variant_id)` |
| `purchase_order_events` | Historial: estado anterior y nuevo, motivo, recepción y autor; una fila por cambio de estado y por recepción | índice `(organization_id, purchase_order_id, created_at)` |
| `goods_receipts` | Recepción: folio `RC-`, fecha de negocio, factura del proveedor (citext), condición de pago, días, vencimiento, estado de pago y totales | `goods_receipts_org_folio_key`; `goods_receipts_supplier_invoice_key` = `UNIQUE(organization_id, supplier_id, supplier_invoice_folio)`; FK `goods_receipts_order_fkey` (proveedor, almacén y sucursal = los de la orden); `goods_receipts_order_ref_key`; índices `(organization_id, purchase_order_id, created_at)` y `(organization_id, due_date)` |
| `goods_receipt_items` | Partidas recibidas (qᵣ > 0) con costo `u` e importes acumulados | `goods_receipt_items_receipt_item_key` = `UNIQUE(goods_receipt_id, purchase_item_id)`; FK `goods_receipt_items_receipt_fkey` y `goods_receipt_items_item_fkey` (la partida es de la orden de la recepción y de la misma variante); índice `(organization_id, purchase_item_id)` |

Columnas nuevas en tablas existentes:

- `inventory_movements.goods_receipt_id` (FK `inventory_movements_org_goods_receipt_fkey`),
  `inventory_movements_goods_receipt_variant_key` = `UNIQUE(goods_receipt_id, variant_id)` e índice
  `(organization_id, goods_receipt_id)`.
- `inventory_operations.purchase_order_id` y `goods_receipt_id` (FK compuestas), `inventory_operations_goods_receipt_key`
  = `UNIQUE(goods_receipt_id)` e índice `(organization_id, purchase_order_id)`.

**CHECK manuales** (al final de `migration.sql`; los enums se comparan con `::text`):

- `suppliers_*_check`: razón social 1–150, nombre comercial 1–100, RFC `^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{2}[0-9A]$` (la
  fecha la revisa la API), teléfono `^[0-9 +()-]{1,20}$`, correo ≤ 254 con `@`, dirección 1–300, notas 1–1000, días
  de crédito 0–365 y `is_active = (deactivated_at IS NULL)`. `supplier_contacts_check`: `position` 1–10, nombre,
  puesto, teléfono y correo.
- `purchase_orders_folio_check` (`^OC-[A-Z0-9-]{2,32}-[0-9]{6,}$`), `purchase_orders_amounts_check` (subtotal −
  descuento + IVA = total, total > 0 y ≤ 9999999.99, 1–200 partidas, versión ≥ 1), `purchase_orders_text_check` y
  `purchase_orders_state_check` (cada estado con sus columnas de autorización, recepción, cierre y cancelación, el
  origen `direct` solo en `received` sin autorización, y las fechas ≥ `created_at`).
- `purchase_items_line_check`, `purchase_items_quantity_check` (0 ≤ recibida ≤ pedida; no recibida = pedida −
  recibida), `purchase_items_cost_check` (costo > 0, 0 ≤ `u` ≤ costo y `u = 0` si el neto es 0),
  `purchase_items_amounts_check` (S = `round(q × c, 2)`, N = S − D, IVA = `round(N × tasa, 2)`, T = N + IVA),
  `purchase_items_discount_check` y `purchase_items_tax_rate_check` (perfil ↔ tasa, como en ventas).
- `purchase_order_events_check`: motivo solo en `closed`/`cancelled` y recepción solo en
  `partially_received`/`received`.
- `goods_receipts_folio_check` (`^RC-…`), `goods_receipts_invoice_check` (folio 1–40 recortado, sin caracteres de
  control; fecha de factura ≤ recepción), `goods_receipts_terms_check` (contado sin días ni vencimiento; crédito con
  1–365 días y `due_date = COALESCE(fecha de factura, received_on) + credit_days`) y `goods_receipts_amounts_check`
  (total ≥ 0: una recepción puede sumar 0.00).
- `goods_receipt_items_check` y `goods_receipt_items_tax_rate_check`.
- Se reemplazan `inventory_movements_source_check` (`purchase_receipt` exige `goods_receipt_id`; `sale_return` y
  `supplier_return` siguen sin documento) e `inventory_operations_document_check` (autorizar, cerrar y cancelar
  llevan solo `purchase_order_id`; recibir y la directa, también `goods_receipt_id`).

Las sumas que cruzan filas (Σ partidas = totales de la orden y de la recepción, recibido = Σ partidas de recepción,
un movimiento por partida de recepción) las garantiza `GoodsReceiptsService` en la misma transacción y las revisa la
conciliación (`purchase_item`, `purchase_receipt_movements`).

## Seed

`npm run db:seed` (`prisma db seed` → `jiti prisma/seed.ts`) es idempotente: se puede correr varias veces y deja
el mismo resultado. Necesita `SEED_ADMIN_PIN` en `.env` (6 dígitos que cumplan la política; `.env.example` trae
uno solo para desarrollo). Crea o actualiza:

- los permisos del catálogo,
- la organización `demo` con la sucursal `matriz` y el almacén `principal` (por defecto),
- los cuatro roles de sistema con sus permisos exactamente como `ROLE_MATRIX`,
- el usuario `admin` (empleado `ADM-001`, rol `admin`, `must_change_pin = true`) **solo si no existe**. Si ya
  existe no toca su PIN, estado ni bloqueo,
- las ocho unidades de medida (`pza`, `kg`, `g`, `l`, `ml`, `m`, `caja`, `paq`; no pisa las que ya existan),
- un catálogo de ejemplo de 5 productos (`src/database/seed/catalog-seed.ts`, `DEMO_CATALOG`) con categorías,
  marcas, variantes, precio inicial y códigos EAN-13. Un producto se identifica por el SKU de su primera
  variante: si ya existe, se salta completo (no se actualiza). No se audita.

Con `SEED_EXTRA_ORGANIZATION=true` repite lo mismo para `demo-b` (solo para probar el aislamiento entre
organizaciones en local), con otro catálogo de 4 productos (`DEMO_B_CATALOG`) sin nombres, SKU ni códigos en
común con el de `demo`. El resumen impreso agrega `catálogo: N creados, M ya existían` por organización.

Después del catálogo, cada organización recibe existencias de ejemplo en `principal`
(`src/database/seed/inventory-seed.ts`, `DEMO_INVENTORY` y `DEMO_B_INVENTORY`): un ajuste `initial_stock`
aplicado, sin actor, con sus movimientos del ledger y los mínimos de la tabla de
`../04-business-rules/inventario.md`. Una línea se salta si la variante no existe o ya tiene movimientos
(`last_movement_seq > 0`), y todas si `principal` falta o está inactivo; una segunda corrida no crea ajustes ni
consume folios. El resumen imprime `inventario: N con existencia, M saltadas`. `npm run db:seed:qa` siembra las de
`demo-b` con la misma regla, así que correr los dos seeds en cualquier orden no duplica nada.

Al final, cada organización (`demo`, y `demo-b` con `SEED_EXTRA_ORGANIZATION=true` o con `db:seed:qa`) recibe el
ejemplo del POS (`src/database/seed/pos-seed.ts`, `seedPosSample`):
- formas de pago Efectivo, Tarjeta y Transferencia (las tiene **toda** organización que crea el seed; no toca las que
  existan, aunque estén desactivadas);
- `allow_negative_stock` encendido (solo si estaba apagado);
- la caja `caja-1` ("Caja 1") en `matriz` con su almacén predeterminado, si no hay una caja con ese código;
- datos del ticket de ejemplo solo en los campos vacíos y si nadie los editó (`ticket_updated_at` NULL): `demo`
  "Abarrotes Demo", pie "¡Gracias por su compra! / Conserve este ticket para cualquier aclaración.", "Av. Juárez 100,
  Centro, Ciudad de México", "55 1234 5678"; `demo-b` "Ferretería Demo B", "Gracias por su preferencia.", "Calle
  Morelos 25, Puebla, Pue.", "222 123 4567".

El resumen imprime `POS creado / ya existía / actualizado`. La segunda corrida no escribe nada: mismos conteos y
`max(updated_at)` de `payment_methods`, `cash_registers`, `permissions`, `organizations` y `branches` (los permisos solo
se reescriben si cambió su descripción).

Después del POS, cada organización recibe su proveedor de ejemplo (`src/database/seed/purchases-seed.ts`,
`seedSupplierSample`): `demo` "Distribuidora del Centro, S.A. de C.V." (RFC `DCE010101AB1`, 15 días, contacto Jorge
Ramírez) y `demo-b` "Ferretería Mayorista del Norte, S.A. de C.V." (RFC `FMN020202CD2`, 30 días, contacto Laura
Méndez). Se busca por RFC: si existe no se toca, ni sus contactos; si no, se crea sin autor. El resumen imprime
`proveedores: N creados, M ya existían`.

`npm run db:seed:qa` crea los usuarios de prueba de `demo-b` (ver `../05-testing/README.md`, "Credenciales de
prueba") y, en la misma transacción y después de ellos, la orden de compra de ejemplo (`seedPurchaseSample`): 4 pza
de `DEMOB-PIN-BL` a 310.0000 IVA 16 % del proveedor de `demo-b`, creada por `qa-almacen`, autorizada por
`qa-gerente` y recibida 2 de 4 por `qa-almacen` (sin factura, crédito a 30 días), con los mismos escritores que la API.
Queda `partially_received` con tres eventos (`null → draft`, `draft → authorized`, `authorized →
partially_received`) y `DEMOB-PIN-BL` sube 2 en `principal` al mismo costo (el promedio sigue en 310.0000). La marca
de idempotencia es una orden del proveedor con la nota "Orden de ejemplo del seed": si existe, o si falta el almacén
`principal`, la variante, el proveedor activo o los usuarios, la salta e imprime el motivo. No audita, no consume
folios en la segunda corrida y no toca usuarios fuera de lo que ya hace el seed de QA.

Las convenciones para los modelos futuros están en `../02-architecture/README.md`.

## Conexión manual

```bash
docker compose exec postgres psql -U cobros -d cobros
```
