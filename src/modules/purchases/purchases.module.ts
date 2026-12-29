import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';

/**
 * Compras y proveedores (fase 7): proveedores, órdenes de compra,
 * recepciones y recepción directa. Importa el catálogo por
 * `SequencesService` (folios `OC-` y `RC-`) y el inventario por el ledger,
 * `InventoryTx` e `InventoryOperationsService` (idempotencia). `AuditModule`
 * es global.
 */
@Module({
  imports: [CatalogModule, InventoryModule],
  controllers: [],
  providers: [],
})
export class PurchasesModule {}
