import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';
import { MAX_IMAGES } from '../domain/limits.js';

/**
 * `PUT /products/:id/images/order`: las imágenes actuales del producto en el
 * orden nuevo. Otro conjunto (faltan, sobran o son de otro producto) → 400
 * `validation_failed` (lo comprueba el servicio).
 */
export class ReorderImagesDto {
  @ApiProperty({ type: [String], format: 'uuid' })
  @IsArray({ message: 'imageIds debe ser una lista' })
  @ArrayMaxSize(MAX_IMAGES, {
    message: `imageIds admite como máximo ${MAX_IMAGES} imágenes`,
  })
  @ArrayUnique({ message: 'imageIds no debe repetir imágenes' })
  @IsUUID('all', { each: true, message: 'imageIds debe contener UUID' })
  imageIds!: string[];
}
