import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { LOG_SINK, type LogSink } from '../../src/common/log-sink.js';

export interface CreateTestAppOptions {
  /** Captura los logs en lugar de mandarlos a stdout. */
  logSink?: LogSink;
}

/** App completa con la misma configuración HTTP que main.ts. */
export async function createTestApp(
  options: CreateTestAppOptions = {},
): Promise<INestApplication<App>> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (options.logSink) {
    builder = builder.overrideProvider(LOG_SINK).useValue(options.logSink);
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>({
    bufferLogs: true,
  });
  configureApp(app);
  await app.init();
  return app;
}
