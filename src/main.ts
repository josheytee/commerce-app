import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { WinstonModule } from 'nest-winston';
import { createAppLogger } from './config/winston-logger.config';
import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { corsOrigins } from './shared/http-security';
import { configureApp } from './app.setup';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // Created here, after AppModule's ConfigModule has loaded .env.
    logger: WinstonModule.createLogger({ instance: createAppLogger() }),
  });

  configureApp(app);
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
