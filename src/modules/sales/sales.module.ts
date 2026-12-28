import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { CashRegistersController } from './cash-registers.controller.js';
import { CashRegistersService } from './cash-registers.service.js';
import { CashReportService } from './cash-report.service.js';
import { CashSessionsController } from './cash-sessions.controller.js';
import { CashSessionsService } from './cash-sessions.service.js';
import { CommerceOperationsService } from './commerce-operations.service.js';
import { CommerceTx } from './commerce-tx.js';

/**
 * Ventas, pagos y cajas (fases 5 y 6, design §1). Un solo módulo porque
 * venta, caja y pagos se escriben en las mismas transacciones. Importa el
 * catálogo (`SequencesService`, folios), el inventario
 * (`InventoryLedgerService`) y auth (`SupervisorAuthService`); `AuditModule`
 * es global.
 */
@Module({
  imports: [CatalogModule, InventoryModule, AuthModule],
  controllers: [CashRegistersController, CashSessionsController],
  providers: [
    CommerceTx,
    CommerceOperationsService,
    CashRegistersService,
    CashSessionsService,
    CashReportService,
  ],
})
export class SalesModule {}
