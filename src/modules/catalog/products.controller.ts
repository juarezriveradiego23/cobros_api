import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  type StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { UuidParamPipe } from '../../common/pipes/uuid-param.pipe.js';
import { auditRequestContext } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser, RequirePermissions } from '../authz/decorators.js';
import { PERMISSIONS } from '../authz/permissions.js';
import type {
  BarcodeLookup,
  ProductDetail,
  ProductImageView,
  ProductPage,
  Variant,
} from './catalog.types.js';
import { ReorderImagesDto } from './dto/images.dto.js';
import {
  CreateProductDto,
  CreateVariantDto,
  ListProductsQuery,
  UpdateProductDto,
} from './dto/products.dto.js';
import { ImageUploadErrorsInterceptor } from './image-upload-errors.interceptor.js';
import {
  ProductImagesService,
  type UploadedImage,
} from './product-images.service.js';
import { ProductsService } from './products.service.js';
import { VariantsService } from './variants.service.js';

/**
 * Productos de la organización del actor (la organización sale del token).
 * `price` y `taxProfile` exigen además `prices.update`.
 */
@ApiTags('catalog')
@ApiBearerAuth()
@Controller('products')
export class ProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly variants: VariantsService,
    private readonly images: ProductImagesService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.PRODUCTS_READ)
  list(
    @CurrentUser() actor: AuthUser,
    @Query() query: ListProductsQuery,
  ): Promise<ProductPage> {
    return this.products.list(actor, query);
  }

  /** Búsqueda exacta del POS (distingue mayúsculas). */
  @Get('by-barcode/:code')
  @RequirePermissions(PERMISSIONS.PRODUCTS_READ)
  lookupByBarcode(
    @CurrentUser() actor: AuthUser,
    @Param('code') code: string,
  ): Promise<BarcodeLookup> {
    return this.products.lookupByBarcode(actor, code);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.PRODUCTS_READ)
  get(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
  ): Promise<ProductDetail> {
    return this.products.get(actor, id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.PRODUCTS_CREATE)
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateProductDto,
    @Req() req: Request,
  ): Promise<ProductDetail> {
    return this.products.create(actor, dto, auditRequestContext(req));
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.PRODUCTS_UPDATE)
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: UpdateProductDto,
    @Req() req: Request,
  ): Promise<ProductDetail> {
    return this.products.update(actor, id, dto, auditRequestContext(req));
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PRODUCTS_DEACTIVATE)
  deactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<ProductDetail> {
    return this.products.setActive(actor, id, false, auditRequestContext(req));
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PRODUCTS_DEACTIVATE)
  reactivate(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Req() req: Request,
  ): Promise<ProductDetail> {
    return this.products.setActive(actor, id, true, auditRequestContext(req));
  }

  @Post(':id/variants')
  @RequirePermissions(PERMISSIONS.PRODUCTS_UPDATE)
  addVariant(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: CreateVariantDto,
    @Req() req: Request,
  ): Promise<Variant> {
    return this.variants.create(actor, id, dto, auditRequestContext(req));
  }

  /** Multipart con una sola parte `file`; JPEG, PNG o WebP por firma. */
  @Post(':id/images')
  @RequirePermissions(PERMISSIONS.PRODUCTS_UPDATE)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @UseInterceptors(ImageUploadErrorsInterceptor, FileInterceptor('file'))
  uploadImage(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @UploadedFile() file: UploadedImage | undefined,
    @Req() req: Request,
  ): Promise<ProductImageView> {
    return this.images.upload(actor, id, file, auditRequestContext(req));
  }

  /** Bytes de la imagen (proxy autenticado; el bucket es privado). */
  @Get(':id/images/:imageId/content')
  @RequirePermissions(PERMISSIONS.PRODUCTS_READ)
  imageContent(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Param('imageId', UuidParamPipe) imageId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile | undefined> {
    return this.images.content(actor, id, imageId, req, res);
  }

  @Put(':id/images/order')
  @RequirePermissions(PERMISSIONS.PRODUCTS_UPDATE)
  reorderImages(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Body() dto: ReorderImagesDto,
    @Req() req: Request,
  ): Promise<ProductImageView[]> {
    return this.images.reorder(actor, id, dto, auditRequestContext(req));
  }

  @Post(':id/images/:imageId/primary')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.PRODUCTS_UPDATE)
  setPrimaryImage(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Param('imageId', UuidParamPipe) imageId: string,
    @Req() req: Request,
  ): Promise<ProductImageView[]> {
    return this.images.setPrimary(actor, id, imageId, auditRequestContext(req));
  }

  @Delete(':id/images/:imageId')
  @RequirePermissions(PERMISSIONS.PRODUCTS_UPDATE)
  removeImage(
    @CurrentUser() actor: AuthUser,
    @Param('id', UuidParamPipe) id: string,
    @Param('imageId', UuidParamPipe) imageId: string,
    @Req() req: Request,
  ): Promise<ProductImageView[]> {
    return this.images.remove(actor, id, imageId, auditRequestContext(req));
  }
}
