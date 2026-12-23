import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { AdjustmentsController } from './adjustments.controller.js';
import { AdjustmentsService } from './adjustments.service.js';
import { InventoryLedgerService } from './inventory-ledger.service.js';
import { InventoryOperationsService } from './inventory-operations.service.js';
import { InventoryReconciliation } from './inventory-reconciliation.js';
import { InventoryTx } from './inventory-tx.js';
import { WarehousesController } from './warehouses.controller.js';
import { WarehousesService } from './warehouses.service.js';

/**
 * Inventario (fase 4): almacenes, ajustes, libro de movimientos, saldos por
 * variante y almacén y conciliación. Importa el catálogo por
 * `SequencesService` (folios). Exporta el ledger para ventas, compras y
 * sincronización.
 */
@Module({
  imports: [AuditModule, CatalogModule],
  controllers: [WarehousesController, AdjustmentsController],
  providers: [
    InventoryTx,
    InventoryLedgerService,
    InventoryReconciliation,
    InventoryOperationsService,
    WarehousesService,
    AdjustmentsService,
  ],
  exports: [InventoryLedgerService, InventoryReconciliation],
})
export class InventoryModule {}
