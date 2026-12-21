import { Global, Module } from '@nestjs/common';
import type { DestinationStream, Level } from 'pino';

/**
 * Destino de logs sustituible. En ejecución normal vale `null` y los logs van
 * a stdout como siempre. Las pruebas lo sobrescriben
 * (`overrideProvider(LOG_SINK)`) para capturar las líneas en memoria.
 */
export const LOG_SINK = Symbol('LOG_SINK');

export type LogSink = { stream: DestinationStream; level: Level } | null;

@Global()
@Module({
  providers: [{ provide: LOG_SINK, useValue: null }],
  exports: [LOG_SINK],
})
export class LogSinkModule {}
