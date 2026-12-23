import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { BarcodesService } from './barcodes.service.js';
import { BrandsController } from './brands.controller.js';
import { BrandsService } from './brands.service.js';
import { CatalogTx } from './catalog-tx.js';
import { CategoriesController } from './categories.controller.js';
import { CategoriesService } from './categories.service.js';
import { PricesService } from './prices.service.js';
import { ProductsController } from './products.controller.js';
import { ProductsService } from './products.service.js';
import { SequencesService } from './sequences.service.js';
import { UnitsController } from './units.controller.js';
import { UnitsService } from './units.service.js';
import { VariantsController } from './variants.controller.js';
import { VariantsService } from './variants.service.js';

/** Catálogo de productos: taxonomía, productos, variantes, precios y códigos. */
@Module({
  imports: [AuditModule],
  controllers: [
    ProductsController,
    VariantsController,
    UnitsController,
    CategoriesController,
    BrandsController,
  ],
  providers: [
    CatalogTx,
    SequencesService,
    PricesService,
    BarcodesService,
    ProductsService,
    VariantsService,
    UnitsService,
    CategoriesService,
    BrandsService,
  ],
  exports: [CatalogTx],
})
export class CatalogModule {}
