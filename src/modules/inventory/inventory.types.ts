/**
 * Tipos de respuesta del inventario (design §9.4). Cantidades con la
 * precisión de la unidad, costos con 4 decimales e importes con 2, todo como
 * texto. Las claves marcadas † solo aparecen con `inventory.read_costs` (se
 * omiten, no van en `null`).
 */
export type Quantity = string;
export type Cost = string;
export type Amount = string;

export interface WarehouseInfo {
  id: string;
  code: string;
  name: string;
  branch: { id: string; code: string; name: string };
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}
