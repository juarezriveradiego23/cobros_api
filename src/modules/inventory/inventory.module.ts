import { Module } from '@nestjs/common';
import { InventoryLedgerService } from './inventory-ledger.service.js';
import { InventoryReconciliation } from './inventory-reconciliation.js';
import { InventoryTx } from './inventory-tx.js';

/**
 * Inventario (fase 4): libro de movimientos, saldos por variante y almacén y
 * conciliación. Exporta el ledger para ventas, compras y sincronización.
 */
@Module({
  providers: [InventoryTx, InventoryLedgerService, InventoryReconciliation],
  exports: [InventoryLedgerService, InventoryReconciliation],
})
export class InventoryModule {}
