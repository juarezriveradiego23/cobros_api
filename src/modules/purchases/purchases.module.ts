import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { GoodsReceiptsService } from './goods-receipts.service.js';
import { PurchaseOrdersController } from './purchase-orders.controller.js';
import { PurchaseOrdersService } from './purchase-orders.service.js';
import { SuppliersController } from './suppliers.controller.js';
import { SuppliersService } from './suppliers.service.js';

/**
 * Compras y proveedores (fase 7): proveedores, órdenes de compra,
 * recepciones y recepción directa. Importa el catálogo por
 * `SequencesService` (folios `OC-` y `RC-`) y el inventario por el ledger,
 * `InventoryTx` e `InventoryOperationsService` (idempotencia). `AuditModule`
 * es global.
 */
@Module({
  imports: [CatalogModule, InventoryModule],
  controllers: [SuppliersController, PurchaseOrdersController],
  providers: [SuppliersService, PurchaseOrdersService, GoodsReceiptsService],
})
export class PurchasesModule {}
