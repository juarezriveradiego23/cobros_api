import { S3Disk, type StorageModuleOptions } from '@nestjs/storage';
import { AppConfig } from '../config/app-config.js';

/** Disco de las imágenes del catálogo (el único y el de por defecto). */
export const IMAGES_DISK = 'images';

/**
 * Opciones de `StorageModule`: un disco S3 (MinIO en local). Construir el
 * `S3Disk` no hace red, así que la API arranca aunque el almacenamiento esté
 * caído. Las credenciales se pasan explícitas para no depender de `AWS_*`.
 */
export function createStorageOptions(config: AppConfig): StorageModuleOptions {
  return {
    default: IMAGES_DISK,
    disks: {
      [IMAGES_DISK]: new S3Disk({
        bucket: config.get('S3_BUCKET'),
        region: config.get('S3_REGION'),
        endpoint: config.get('S3_ENDPOINT'),
        forcePathStyle: config.get('S3_FORCE_PATH_STYLE'),
        credentials: {
          accessKeyId: config.get('S3_ACCESS_KEY'),
          secretAccessKey: config.get('S3_SECRET_KEY'),
        },
        timeout: '10s',
        retry: 2,
      }),
    },
  };
}
