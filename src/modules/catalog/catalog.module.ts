import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { BrandsController } from './brands.controller.js';
import { BrandsService } from './brands.service.js';
import { CatalogTx } from './catalog-tx.js';
import { CategoriesController } from './categories.controller.js';
import { CategoriesService } from './categories.service.js';
import { UnitsController } from './units.controller.js';
import { UnitsService } from './units.service.js';

/** Catálogo de productos: taxonomía, productos, variantes, precios y códigos. */
@Module({
  imports: [AuditModule],
  controllers: [UnitsController, CategoriesController, BrandsController],
  providers: [CatalogTx, UnitsService, CategoriesService, BrandsService],
  exports: [CatalogTx],
})
export class CatalogModule {}
