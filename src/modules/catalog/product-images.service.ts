import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  NotFoundException,
  type StreamableFile,
} from '@nestjs/common';
import { serveFile, StorageDisk, StorageServiceError } from '@nestjs/storage';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import {
  imageNotFound,
  productNotFound,
  storageUnavailable,
  tooManyImages,
  unsupportedImageType,
  validationFailed,
} from './catalog-errors.js';
import { toImageView } from './catalog-mappers.js';
import {
  CatalogTx,
  catalogAuditEntry,
  type RequestContext,
  type Tx,
} from './catalog-tx.js';
import type { ProductImageView } from './catalog.types.js';
import {
  type AllowedImageType,
  detectImageType,
  imageExtension,
} from './domain/image-type.js';
import { MAX_IMAGES } from './domain/limits.js';
import type { ReorderImagesDto } from './dto/images.dto.js';

/** Lo que el servicio usa del archivo que dejó multer (en memoria). */
export interface UploadedImage {
  buffer: Buffer;
  size: number;
}

/** La clave nunca se reutiliza, así que el contenido es inmutable. */
export const IMAGE_CACHE_CONTROL = 'private, max-age=86400, immutable';

const IMAGE_ORDER = [{ position: 'asc' as const }, { id: 'asc' as const }];

/**
 * Imágenes de producto (design §6.7, §9.4). El objeto vive en el disco de
 * imágenes con la clave `{organización}/products/{producto}/{uuid}.{ext}`; el
 * cliente nunca la ve y solo lee el contenido por la API, con su token.
 */
@Injectable()
export class ProductImagesService {
  private readonly logger = new Logger(ProductImagesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogTx: CatalogTx,
    private readonly disk: StorageDisk,
    private readonly audit: AuditService,
  ) {}

  /** `POST /products/:id/images` en el orden exacto de §6.7. */
  async upload(
    actor: AuthUser,
    productId: string,
    file: UploadedImage | undefined,
    context: RequestContext,
  ): Promise<ProductImageView> {
    if (!file) {
      throw validationFailed('Envía una imagen en el campo "file"');
    }
    const type = detectImageType(file.buffer);
    if (!type) {
      throw unsupportedImageType();
    }
    const organizationId = actor.organizationId;
    // Pre-chequeo sin bloqueo: evita subir un objeto que se va a rechazar.
    const product = await this.prisma.product.findUnique({
      where: { organizationId_id: { organizationId, id: productId } },
      select: { _count: { select: { images: true } } },
    });
    if (!product) {
      throw productNotFound();
    }
    if (product._count.images >= MAX_IMAGES) {
      throw tooManyImages();
    }
    const key = `${organizationId}/products/${productId}/${randomUUID()}.${imageExtension(type)}`;
    try {
      await this.disk.put(key, file.buffer, {
        contentType: type,
        cacheControl: IMAGE_CACHE_CONTROL,
      });
    } catch (error) {
      throw this.storageError(error);
    }
    try {
      return await this.catalogTx.write(async (tx) => {
        await this.catalogTx.lockProduct(tx, organizationId, productId);
        const images = await tx.productImage.findMany({
          where: { organizationId, productId },
          select: { position: true, isPrimary: true },
        });
        if (images.length >= MAX_IMAGES) {
          throw tooManyImages();
        }
        const position =
          images.length === 0
            ? 0
            : Math.max(...images.map((image) => image.position)) + 1;
        const image = await tx.productImage.create({
          data: {
            organizationId,
            productId,
            objectKey: key,
            contentType: type,
            sizeBytes: file.size,
            position,
            isPrimary: !images.some((row) => row.isPrimary),
            createdById: actor.id,
          },
        });
        await this.touchProduct(tx, productId);
        await this.record(
          tx,
          actor,
          context,
          'product_images.uploaded',
          image.id,
          {
            productId,
            contentType: image.contentType,
            sizeBytes: image.sizeBytes,
          },
        );
        return toImageView(image);
      });
    } catch (error) {
      await this.deleteObject(key, 'objeto huérfano tras una subida fallida');
      throw error;
    }
  }

  /**
   * `GET /products/:id/images/:imageId/content`: los bytes con `Content-Type`,
   * `ETag`, `Cache-Control` y `nosniff`; `If-None-Match` → 304.
   */
  async content(
    actor: AuthUser,
    productId: string,
    imageId: string,
    req: unknown,
    res: unknown,
  ): Promise<StreamableFile | undefined> {
    const image = await this.prisma.productImage.findFirst({
      where: { organizationId: actor.organizationId, productId, id: imageId },
      select: { id: true, objectKey: true, contentType: true },
    });
    if (!image) {
      throw imageNotFound();
    }
    try {
      return await serveFile(this.disk, image.objectKey, {
        req,
        res,
        disposition: 'inline',
        filename: `${image.id}.${imageExtension(image.contentType as AllowedImageType)}`,
      });
    } catch (error) {
      if (error instanceof NotFoundException) {
        // La fila existe y el objeto no: inconsistencia que hay que revisar.
        this.logger.error({
          productId,
          imageId,
          msg: 'la imagen existe en la BD pero no en el almacenamiento',
        });
        throw imageNotFound();
      }
      throw this.storageError(error);
    }
  }

  /**
   * `DELETE /products/:id/images/:imageId`: borra la fila, renumera
   * `position` y, si era la principal, pasa a principal la primera. El objeto
   * se borra después del commit.
   */
  async remove(
    actor: AuthUser,
    productId: string,
    imageId: string,
    context: RequestContext,
  ): Promise<ProductImageView[]> {
    const organizationId = actor.organizationId;
    const { images, objectKey } = await this.catalogTx.write(async (tx) => {
      await this.catalogTx.lockProduct(tx, organizationId, productId);
      const image = await this.find(tx, actor, productId, imageId);
      await tx.productImage.delete({ where: { id: image.id } });
      const rest = await tx.productImage.findMany({
        where: { organizationId, productId },
        orderBy: IMAGE_ORDER,
      });
      for (const [index, row] of rest.entries()) {
        const isPrimary = image.isPrimary ? index === 0 : row.isPrimary;
        if (row.position !== index || row.isPrimary !== isPrimary) {
          await tx.productImage.update({
            where: { id: row.id },
            data: { position: index, isPrimary },
          });
        }
      }
      await this.touchProduct(tx, productId);
      await this.record(
        tx,
        actor,
        context,
        'product_images.removed',
        image.id,
        {
          productId,
          contentType: image.contentType,
          sizeBytes: image.sizeBytes,
        },
      );
      return {
        images: await this.list(tx, organizationId, productId),
        objectKey: image.objectKey,
      };
    });
    await this.deleteObject(objectKey, 'objeto huérfano tras quitar la imagen');
    return images;
  }

  /** `PUT /products/:id/images/order`: exactamente las imágenes actuales. */
  reorder(
    actor: AuthUser,
    productId: string,
    dto: ReorderImagesDto,
    context: RequestContext,
  ): Promise<ProductImageView[]> {
    const organizationId = actor.organizationId;
    return this.catalogTx.write(async (tx) => {
      await this.catalogTx.lockProduct(tx, organizationId, productId);
      const current = await tx.productImage.findMany({
        where: { organizationId, productId },
        select: { id: true, position: true },
      });
      const byId = new Map(current.map((row) => [row.id, row]));
      if (
        dto.imageIds.length !== current.length ||
        !dto.imageIds.every((id) => byId.has(id))
      ) {
        throw validationFailed(
          'imageIds debe contener exactamente las imágenes actuales del producto',
        );
      }
      for (const [index, id] of dto.imageIds.entries()) {
        if (byId.get(id)?.position !== index) {
          await tx.productImage.update({
            where: { id },
            data: { position: index },
          });
        }
      }
      await this.touchProduct(tx, productId);
      await this.audit.record(
        catalogAuditEntry(
          actor,
          context,
          'product_images.reordered',
          'product',
          productId,
          { productId },
        ),
        tx,
      );
      return this.list(tx, organizationId, productId);
    });
  }

  /** `POST /products/:id/images/:imageId/primary`: desmarca todas, marca una. */
  setPrimary(
    actor: AuthUser,
    productId: string,
    imageId: string,
    context: RequestContext,
  ): Promise<ProductImageView[]> {
    const organizationId = actor.organizationId;
    return this.catalogTx.write(async (tx) => {
      await this.catalogTx.lockProduct(tx, organizationId, productId);
      const image = await this.find(tx, actor, productId, imageId);
      if (!image.isPrimary) {
        await tx.productImage.updateMany({
          where: { organizationId, productId, isPrimary: true },
          data: { isPrimary: false },
        });
        await tx.productImage.update({
          where: { id: image.id },
          data: { isPrimary: true },
        });
        await this.touchProduct(tx, productId);
        await this.record(
          tx,
          actor,
          context,
          'product_images.primary_changed',
          image.id,
          { productId },
        );
      }
      return this.list(tx, organizationId, productId);
    });
  }

  private async list(
    tx: Tx,
    organizationId: string,
    productId: string,
  ): Promise<ProductImageView[]> {
    const rows = await tx.productImage.findMany({
      where: { organizationId, productId },
      orderBy: IMAGE_ORDER,
    });
    return rows.map(toImageView);
  }

  private async find(
    tx: Tx,
    actor: AuthUser,
    productId: string,
    imageId: string,
  ) {
    const image = await tx.productImage.findFirst({
      where: { organizationId: actor.organizationId, productId, id: imageId },
    });
    if (!image) {
      throw imageNotFound();
    }
    return image;
  }

  /** Mueve `updated_at` del producto (cursor del sync futuro, §4.5). */
  private async touchProduct(tx: Tx, productId: string): Promise<void> {
    await tx.product.update({
      where: { id: productId },
      data: { updatedAt: new Date() },
    });
  }

  /**
   * `StorageServiceError` → 503 `storage_unavailable` con log `warn` sin el
   * objeto de error (solo código, operación y estado del almacenamiento).
   */
  private storageError(error: unknown): unknown {
    if (error instanceof StorageServiceError) {
      this.logger.warn({
        code: error.code,
        operation: error.operation,
        upstreamStatus: error.upstreamStatus,
        msg: 'almacenamiento de imágenes no disponible',
      });
      return storageUnavailable();
    }
    return error;
  }

  /** Borra un objeto; si falla solo registra `warn` con la clave. */
  private async deleteObject(key: string, msg: string): Promise<void> {
    try {
      await this.disk.delete(key);
    } catch (error) {
      this.logger.warn({
        key,
        code: error instanceof StorageServiceError ? error.code : undefined,
        msg,
      });
    }
  }

  private record(
    tx: Tx,
    actor: AuthUser,
    context: RequestContext,
    action: string,
    imageId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record(
      catalogAuditEntry(
        actor,
        context,
        action,
        'product_image',
        imageId,
        metadata,
      ),
      tx,
    );
  }
}
