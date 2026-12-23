import type { INestApplication } from '@nestjs/common';
import {
  InMemoryDisk,
  STORAGE_MODULE_OPTIONS,
  StorageDisk,
  type StorageModuleOptions,
} from '@nestjs/storage';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { LOG_SINK, type LogSink } from '../../src/common/log-sink.js';
import { IMAGES_DISK } from '../../src/storage/storage.config.js';

export interface CreateTestAppOptions {
  /** Captura los logs en lugar de mandarlos a stdout. */
  logSink?: LogSink;
  /**
   * Almacenamiento de imágenes. Por defecto un `InMemoryDisk` nuevo, así
   * ninguna e2e toca MinIO; `'s3'` usa la configuración real (bucket de
   * pruebas de vitest.config.e2e.ts); también se pueden pasar opciones propias.
   */
  storage?: 's3' | StorageModuleOptions;
}

/** App completa con la misma configuración HTTP que main.ts. */
export async function createTestApp(
  options: CreateTestAppOptions = {},
): Promise<INestApplication<App>> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (options.logSink) {
    builder = builder.overrideProvider(LOG_SINK).useValue(options.logSink);
  }
  if (options.storage !== 's3') {
    const storage: StorageModuleOptions = options.storage ?? {
      default: IMAGES_DISK,
      disks: { [IMAGES_DISK]: new InMemoryDisk() },
    };
    builder = builder
      .overrideProvider(STORAGE_MODULE_OPTIONS)
      .useValue(storage);
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>({
    bufferLogs: true,
  });
  configureApp(app);
  await app.init();
  return app;
}

/** El disco de imágenes que usa la app (el de por defecto). */
export function storageDisk(app: INestApplication): StorageDisk {
  return app.get(StorageDisk);
}

/** El `InMemoryDisk` de una app creada sin `storage: 's3'`. */
export function memoryDisk(app: INestApplication): InMemoryDisk {
  const disk = storageDisk(app);
  if (!(disk instanceof InMemoryDisk)) {
    throw new Error('La app de pruebas no usa un InMemoryDisk');
  }
  return disk;
}
