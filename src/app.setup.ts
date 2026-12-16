import {
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import {
  API_DEFAULT_VERSION,
  API_PREFIX,
  SWAGGER_PATH,
} from './common/constants.js';
import { isOriginAllowed } from './common/cors.js';
import { AppConfig } from './config/app-config.js';

/**
 * Configuración HTTP común. La usan main.ts y las pruebas e2e para que la
 * app de pruebas se comporte igual que la real.
 */
export function configureApp(app: INestApplication): INestApplication {
  const config = app.get(AppConfig);

  app.useLogger(app.get(Logger));
  app.use(helmet());

  const policy = {
    isDevelopment: config.isDevelopment,
    allowedOrigins: config.get('CORS_ORIGINS'),
  };
  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => callback(null, isOriginAllowed(origin, policy)),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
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
