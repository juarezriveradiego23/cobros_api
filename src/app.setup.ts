import {
  BadRequestException,
  INestApplication,
  ValidationError,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import {
  API_DEFAULT_VERSION,
  API_PREFIX,
  SWAGGER_PATH,
} from './common/constants.js';
import { corsPolicyFrom, isOriginAllowed } from './common/cors.js';
import { AppConfig } from './config/app-config.js';

/**
 * Configuración HTTP común. La usan main.ts y las pruebas e2e para que la
 * app de pruebas se comporte igual que la real.
 */
export function configureApp(app: INestApplication): INestApplication {
  const config = app.get(AppConfig);

  app.useLogger(app.get(Logger));
  app.use(helmet());
  // Lee la cookie de refresh del cliente web (/auth/refresh y /auth/logout).
  app.use(cookieParser());

  const policy = corsPolicyFrom(config);
  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => callback(null, isOriginAllowed(origin, policy)),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Accept',
      'Content-Type',
      'Authorization',
      'X-Cobros-Client',
      // Aplicar, enviar y recibir del inventario (idempotencia).
      'Idempotency-Key',
    ],
    // El front lee Retry-After de los 429 para decir cuánto esperar, e
    // Idempotent-Replayed para saber si un comando de inventario se repitió.
    exposedHeaders: ['Retry-After', 'Idempotent-Replayed'],
  });

  app.setGlobalPrefix(API_PREFIX);
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: API_DEFAULT_VERSION,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) =>
        new BadRequestException({
          message: validationMessages(errors),
          errorCode: 'validation_failed',
        }),
    }),
  );

  // En producción no se publica el contrato de la API.
  if (!config.isProduction) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('Cobros API')
        .setDescription('API de la plataforma integral comercial Cobros')
        .setVersion('1')
        .addBearerAuth()
        .build(),
    );
    SwaggerModule.setup(SWAGGER_PATH, app, document);
  }

  app.enableShutdownHooks();
  return app;
}

/**
 * Aplana los errores de class-validator (incluidos los de objetos anidados)
 * en una lista de mensajes, con la ruta de la propiedad como prefijo en los
 * anidados, igual que el ValidationPipe por defecto.
 */
function validationMessages(
  errors: readonly ValidationError[],
  parentPath = '',
): string[] {
  return errors.flatMap((error) => {
    const own = Object.values(error.constraints ?? {}).map((message) =>
      parentPath ? `${parentPath}.${message}` : message,
    );
    const childPath = parentPath
      ? `${parentPath}.${error.property}`
      : error.property;
    return [...own, ...validationMessages(error.children ?? [], childPath)];
  });
}
