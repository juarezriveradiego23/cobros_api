import type { WarehouseInfo } from './inventory.types.js';

/** Filas → tipos de respuesta del inventario (design §9.4, §9.7). */

export interface WarehouseRow {
  id: string;
  code: string;
  name: string;
  isDefault: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  branch: { id: string; code: string; name: string };
}

export function toWarehouseInfo(row: WarehouseRow): WarehouseInfo {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    branch: { id: row.branch.id, code: row.branch.code, name: row.branch.name },
    isDefault: row.isDefault,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
