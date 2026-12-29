/**
 * Catálogo de permisos y matriz de los roles de sistema. Es la fuente única:
 * el seed, los guards y la documentación leen este archivo.
 *
 * Convención: `<dominio>.<acción>`, dominio en plural y snake_case, acción en
 * snake_case (p. ej. `sales.create`, `inventory.adjust`).
 */
export const PERMISSIONS = {
  USERS_READ: 'users.read',
  USERS_CREATE: 'users.create',
  USERS_UPDATE: 'users.update',
  USERS_DEACTIVATE: 'users.deactivate',
  USERS_RESET_PIN: 'users.reset_pin',
  ROLES_READ: 'roles.read',
  ROLES_MANAGE: 'roles.manage',
  BRANCHES_READ: 'branches.read',
  PRODUCTS_READ: 'products.read',
  PRODUCTS_CREATE: 'products.create',
  PRODUCTS_UPDATE: 'products.update',
  PRODUCTS_DEACTIVATE: 'products.deactivate',
  PRICES_UPDATE: 'prices.update',
  CATEGORIES_MANAGE: 'categories.manage',
  BRANDS_MANAGE: 'brands.manage',
  UNITS_MANAGE: 'units.manage',
  INVENTORY_READ: 'inventory.read',
  INVENTORY_ADJUST: 'inventory.adjust',
  INVENTORY_TRANSFER: 'inventory.transfer',
  // `inventory.costs.read` no cabe: permissions_code_check admite un solo punto.
  INVENTORY_READ_COSTS: 'inventory.read_costs',
  WAREHOUSES_MANAGE: 'warehouses.manage',
  SALES_CREATE: 'sales.create',
  SALES_READ: 'sales.read',
  SALES_READ_ALL: 'sales.read_all',
  SALES_CANCEL: 'sales.cancel',
  // `sales.discount.authorize` no cabe: permissions_code_check admite un solo punto.
  SALES_AUTHORIZE_DISCOUNT: 'sales.authorize_discount',
  PAYMENTS_VERIFY: 'payments.verify',
  PAYMENTS_REFUND: 'payments.refund',
  CASH_OPEN: 'cash.open',
  CASH_CLOSE: 'cash.close',
  CASH_MOVEMENTS: 'cash.movements',
  CASH_CLOSE_ANY: 'cash.close_any',
  REPORTS_CASH: 'reports.cash',
  CASH_REGISTERS_MANAGE: 'cash_registers.manage',
  // `settings.ticket` no sigue `<dominio>.<acción>`.
  TICKET_SETTINGS_MANAGE: 'ticket_settings.manage',
  SUPPLIERS_READ: 'suppliers.read',
  SUPPLIERS_MANAGE: 'suppliers.manage',
  PURCHASES_READ: 'purchases.read',
  PURCHASES_CREATE: 'purchases.create',
  PURCHASES_APPROVE: 'purchases.approve',
  PURCHASES_RECEIVE: 'purchases.receive',
  PURCHASES_RECEIVE_DIRECT: 'purchases.receive_direct',
  // Cancelar y cerrar órdenes (design de compras D3).
  PURCHASES_CANCEL: 'purchases.cancel',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: readonly Permission[] =
  Object.values(PERMISSIONS);

export const PERMISSION_DESCRIPTIONS: Record<Permission, string> = {
  'users.read': 'Ver usuarios',
  'users.create': 'Dar de alta usuarios',
  'users.update': 'Editar datos y roles',
  'users.deactivate': 'Desactivar y reactivar',
  'users.reset_pin': 'Restablecer PIN',
  'roles.read': 'Ver roles y permisos',
  'roles.manage': 'Editar la matriz (reservado, sin endpoint todavía)',
  'branches.read': 'Ver sucursales',
  'products.read':
    'Ver productos, categorías, marcas, unidades e historial de precios',
  'products.create': 'Dar de alta productos',
  'products.update':
    'Editar productos, variantes, códigos de barras e imágenes',
  'products.deactivate': 'Desactivar y reactivar productos y variantes',
  'prices.update': 'Fijar y cambiar precios y el perfil de IVA',
  'categories.manage': 'Administrar categorías',
  'brands.manage': 'Administrar marcas',
  'units.manage': 'Administrar unidades de medida',
  'inventory.read':
    'Ver existencias, kardex, ajustes, transferencias y almacenes',
  'inventory.adjust':
    'Crear, editar, aplicar y cancelar ajustes; fijar mínimos',
  'inventory.transfer':
    'Crear, editar, enviar, recibir y cancelar transferencias',
  'inventory.read_costs': 'Ver y capturar costos de inventario y de compras',
  'warehouses.manage': 'Dar de alta, editar, desactivar y reactivar almacenes',
  'sales.create': 'Vender en su sesión de caja',
  'sales.read': 'Ver sus ventas y tickets',
  'sales.read_all': 'Ver todas las ventas de la organización',
  'sales.cancel': 'Cancelar ventas o autorizarlo con su PIN',
  'sales.authorize_discount': 'Descontar sin límite o autorizarlo con su PIN',
  'payments.verify': 'Verificar o rechazar transferencias',
  'payments.refund': 'Completar o rechazar reembolsos',
  'cash.open': 'Abrir una sesión de caja',
  'cash.close': 'Cerrar su sesión y ver su corte',
  'cash.movements': 'Entradas y retiros en su sesión',
  'cash.close_any': 'Cerrar la sesión de otro cajero',
  'reports.cash': 'Ver sesiones y cortes de todas las cajas',
  'cash_registers.manage': 'Administrar cajas',
  'ticket_settings.manage': 'Editar los datos del ticket',
  'suppliers.read': 'Ver y buscar proveedores y sus contactos',
  'suppliers.manage': 'Dar de alta, editar, desactivar y reactivar proveedores',
  'purchases.read': 'Ver órdenes de compra, recepciones e historial',
  'purchases.create': 'Crear y editar órdenes de compra en borrador',
  'purchases.approve': 'Autorizar órdenes de compra',
  'purchases.receive': 'Recibir mercancía de órdenes autorizadas',
  'purchases.receive_direct': 'Registrar recepciones directas sin orden previa',
  'purchases.cancel': 'Cancelar y cerrar órdenes de compra',
};

/** Roles que el seed crea en cada organización (`is_system = true`). */
export const SYSTEM_ROLES = {
  admin: {
    name: 'Administrador',
    description: 'Acceso completo a la organización',
  },
  manager: {
    name: 'Gerente',
    description: 'Administra usuarios, salvo a los administradores',
  },
  cashier: {
    name: 'Cajero',
    description: 'Opera la caja y consulta el catálogo',
  },
  warehouse_keeper: {
    name: 'Almacenista',
    description: 'Opera el almacén; da de alta y edita productos',
  },
} as const satisfies Record<string, { name: string; description: string }>;

export type SystemRoleCode = keyof typeof SYSTEM_ROLES;

/** Código del rol que cuenta para la regla "siempre queda un administrador". */
export const ADMIN_ROLE_CODE: SystemRoleCode = 'admin';

/**
 * Permisos de cada rol de sistema. El Gerente tiene todo el catálogo, todo
 * el inventario y ventas y caja salvo administrar cajas y los datos del
 * ticket, pero no `roles.manage` (no administra a los administradores). El
 * Cajero consulta el catálogo y las existencias, vende en su sesión, ve sus
 * ventas y abre, cierra y mueve efectivo en su caja. El Almacenista además
 * da de alta y edita productos (sin precios, perfil de IVA ni
 * desactivaciones) y opera el inventario (ajustes, transferencias y costos),
 * sin administrar almacenes. En compras, el Gerente tiene todo; el
 * Almacenista ve proveedores, ve, crea y recibe órdenes y registra
 * recepciones directas, sin autorizar, cancelar ni cerrar, ni administrar
 * proveedores; el Cajero no tiene compras. Todo rol con un comando de compras
 * tiene `purchases.read`. Cajero y Almacenista son subconjuntos del
 * Gerente, así que este los puede administrar. Cada módulo nuevo agrega aquí
 * sus permisos y mantiene esa regla.
 */
export const ROLE_MATRIX: Record<SystemRoleCode, readonly Permission[]> = {
  admin: ALL_PERMISSIONS,
  manager: [
    PERMISSIONS.USERS_READ,
    PERMISSIONS.USERS_CREATE,
    PERMISSIONS.USERS_UPDATE,
    PERMISSIONS.USERS_DEACTIVATE,
    PERMISSIONS.USERS_RESET_PIN,
    PERMISSIONS.ROLES_READ,
    PERMISSIONS.BRANCHES_READ,
    PERMISSIONS.PRODUCTS_READ,
    PERMISSIONS.PRODUCTS_CREATE,
    PERMISSIONS.PRODUCTS_UPDATE,
    PERMISSIONS.PRODUCTS_DEACTIVATE,
    PERMISSIONS.PRICES_UPDATE,
    PERMISSIONS.CATEGORIES_MANAGE,
    PERMISSIONS.BRANDS_MANAGE,
    PERMISSIONS.UNITS_MANAGE,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_ADJUST,
    PERMISSIONS.INVENTORY_TRANSFER,
    PERMISSIONS.INVENTORY_READ_COSTS,
    PERMISSIONS.WAREHOUSES_MANAGE,
    PERMISSIONS.SALES_CREATE,
    PERMISSIONS.SALES_READ,
    PERMISSIONS.SALES_READ_ALL,
    PERMISSIONS.SALES_CANCEL,
    PERMISSIONS.SALES_AUTHORIZE_DISCOUNT,
    PERMISSIONS.PAYMENTS_VERIFY,
    PERMISSIONS.PAYMENTS_REFUND,
    PERMISSIONS.CASH_OPEN,
    PERMISSIONS.CASH_CLOSE,
    PERMISSIONS.CASH_MOVEMENTS,
    PERMISSIONS.CASH_CLOSE_ANY,
    PERMISSIONS.REPORTS_CASH,
    PERMISSIONS.SUPPLIERS_READ,
    PERMISSIONS.SUPPLIERS_MANAGE,
    PERMISSIONS.PURCHASES_READ,
    PERMISSIONS.PURCHASES_CREATE,
    PERMISSIONS.PURCHASES_APPROVE,
    PERMISSIONS.PURCHASES_RECEIVE,
    PERMISSIONS.PURCHASES_RECEIVE_DIRECT,
    PERMISSIONS.PURCHASES_CANCEL,
  ],
  cashier: [
    PERMISSIONS.PRODUCTS_READ,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.SALES_CREATE,
    PERMISSIONS.SALES_READ,
    PERMISSIONS.CASH_OPEN,
    PERMISSIONS.CASH_CLOSE,
    PERMISSIONS.CASH_MOVEMENTS,
  ],
  warehouse_keeper: [
    PERMISSIONS.PRODUCTS_READ,
    PERMISSIONS.PRODUCTS_CREATE,
    PERMISSIONS.PRODUCTS_UPDATE,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_ADJUST,
    PERMISSIONS.INVENTORY_TRANSFER,
    PERMISSIONS.INVENTORY_READ_COSTS,
    PERMISSIONS.SUPPLIERS_READ,
    PERMISSIONS.PURCHASES_READ,
    PERMISSIONS.PURCHASES_CREATE,
    PERMISSIONS.PURCHASES_RECEIVE,
    PERMISSIONS.PURCHASES_RECEIVE_DIRECT,
  ],
};
