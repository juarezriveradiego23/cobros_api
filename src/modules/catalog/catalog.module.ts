import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { AppConfig } from '../../config/app-config.js';
import { AuditModule } from '../audit/audit.module.js';
import { BarcodesService } from './barcodes.service.js';
import { BrandsController } from './brands.controller.js';
import { BrandsService } from './brands.service.js';
import { CatalogTx } from './catalog-tx.js';
import { CategoriesController } from './categories.controller.js';
import { CategoriesService } from './categories.service.js';
import { PricesService } from './prices.service.js';
import { ProductImagesService } from './product-images.service.js';
import { ProductsController } from './products.controller.js';
import { ProductsService } from './products.service.js';
import { SequencesService } from './sequences.service.js';
import { UnitsController } from './units.controller.js';
import { UnitsService } from './units.service.js';
import { VariantsController } from './variants.controller.js';
import { VariantsService } from './variants.service.js';

/**
 * Catálogo de productos: taxonomía, productos, variantes, precios, códigos e
 * imágenes. multer guarda la imagen en memoria (sin `storage`) con un solo
 * archivo de hasta `IMAGE_MAX_BYTES` y sin otros campos.
 */
@Module({
  imports: [
    AuditModule,
    MulterModule.registerAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({
        limits: {
          fileSize: config.get('IMAGE_MAX_BYTES'),
          files: 1,
          fields: 0,
        },
      }),
    }),
  ],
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
    ProductImagesService,
    VariantsService,
    UnitsService,
    CategoriesService,
    BrandsService,
  ],
  // SequencesService: folios de ajustes y transferencias del inventario.
  exports: [CatalogTx, SequencesService],
})
export class CatalogModule {}
