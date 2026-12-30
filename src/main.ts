import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { WinstonModule } from 'nest-winston';
import { createAppLogger } from './config/winston-logger.config';
import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { buildOpenApiDocument, setupOpenApi } from './openapi';
import { setupDeveloperPortal } from './developer-portal/portal';
import { corsOrigins } from './shared/http-security';
import { configureApp } from './app.setup';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // Created here, after AppModule's ConfigModule has loaded .env.
    logger: WinstonModule.createLogger({ instance: createAppLogger() }),
  });

  configureApp(app);
  // SIGTERM on deploys: stop background jobs and close the DB pool cleanly.
  app.enableShutdownHooks();
  if (!corsOrigins()) {
    Logger.warn(
      'CORS_ORIGINS is not set: browsers on other origins cannot call this API',
      'Bootstrap',
    );
  }

  // Ignore HMR and SSE routes
  app.use((req, res, next) => {
    if (req.url.includes('__webpack_hmr') || req.url.includes('_loading/sse')) {
      return res.status(204).send();
    }
    next();
  });

  const openApi = buildOpenApiDocument(app);
  setupOpenApi(app, openApi);
  setupDeveloperPortal(app, openApi);

  const port = process.env.PORT || 3000;

  await app.listen(port);
}
bootstrap();
