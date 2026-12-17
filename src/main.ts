import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { WinstonModule } from 'nest-winston';
import { instance } from './config/winston-logger.config';
import { Logger, ValidationPipe, VersioningType } from '@nestjs/common';
import { join } from 'path';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { GLOBAL_VALIDATION_OPTIONS } from './shared/validation';
import helmet from 'helmet';
import { corsOptions, corsOrigins, sandboxUploads } from './shared/http-security';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: WinstonModule.createLogger({
      instance: instance,
    }),
  });

  // Security headers. CSP is left to the uploads route below: this is a JSON
  // API, and a global CSP would break the Swagger UI. Resources stay
  // loadable cross-origin so the storefront can show uploaded images.
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use('/uploads', sandboxUploads);

  // Serve static files
  app.useStaticAssets(join(__dirname, '..', 'uploads'), {
    prefix: '/uploads/',
  });

  // CORS: only the origins in CORS_ORIGINS (see shared/http-security.ts).
  app.enableCors(corsOptions());
  if (!corsOrigins()) {
    Logger.warn(
      'CORS_ORIGINS is not set: browsers on other origins cannot call this API',
      'Bootstrap',
    );
  }

  // Validate every request body/query against its DTO. Unknown properties
  // are stripped (not rejected) so existing clients keep working.
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_OPTIONS));

  // Set the global prefix
  app.setGlobalPrefix('api');

  // Enable API versioning
  app.enableVersioning({
    type: VersioningType.URI, // Versioning via URI (/v1, /v2, etc.)
  });

  // Ignore HMR and SSE routes
  app.use((req, res, next) => {
    if (req.url.includes('__webpack_hmr') || req.url.includes('_loading/sse')) {
      return res.status(204).send();
    }
    next();
  });

  const config = new DocumentBuilder()
    .setTitle('Ojalanta API')
    .setDescription('Multi-vendor marketplace API')
    .setVersion('1.0')
    .addBearerAuth() // 🔐 for JWT
    // .addServer('http://localhost:3000')
    // .addServer('https://commerce-app-mv98.onrender.com') // change later
    .build();

  const document = SwaggerModule.createDocument(app, config);

  SwaggerModule.setup('api/docs', app, document, {
    swaggerOptions: {
      persistAuthorization: true, // keeps token after refresh
    },
  });

  const port = process.env.PORT || 3000;

  await app.listen(port);
}
bootstrap();
