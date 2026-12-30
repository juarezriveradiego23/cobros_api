import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { AdjustmentsController } from './adjustments.controller.js';
import { AdjustmentsService } from './adjustments.service.js';
import { InventoryLedgerService } from './inventory-ledger.service.js';
import { InventoryOperationsService } from './inventory-operations.service.js';
import { InventoryReconciliation } from './inventory-reconciliation.js';
import { InventoryTx } from './inventory-tx.js';
import { InventoryController } from './inventory.controller.js';
import { StockService } from './stock.service.js';
import { TransfersController } from './transfers.controller.js';
import { TransfersService } from './transfers.service.js';
import { WarehousesController } from './warehouses.controller.js';
import { WarehousesService } from './warehouses.service.js';

/**
 * Inventario (fase 4): almacenes, ajustes, transferencias, libro de movimientos, saldos por
 * variante y almacén y conciliación. Importa el catálogo por
 * `SequencesService` (folios). Exporta el ledger para ventas, compras y
 * sincronización, y `InventoryTx` e `InventoryOperationsService` para compras.
 */
@Module({
  imports: [AuditModule, CatalogModule],
  controllers: [
    WarehousesController,
    InventoryController,
    AdjustmentsController,
    TransfersController,
  ],
  providers: [
    InventoryTx,
    InventoryLedgerService,
    InventoryReconciliation,
    InventoryOperationsService,
    WarehousesService,
    StockService,
    AdjustmentsService,
    TransfersService,
  ],
  exports: [
    InventoryLedgerService,
    InventoryReconciliation,
    InventoryTx,
    InventoryOperationsService,
  ],
})
export class InventoryModule {}
