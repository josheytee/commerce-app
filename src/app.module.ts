import { Logger, MiddlewareConsumer, Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { DatabaseModule } from './infrastructure/database/database.module';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { rateLimitOptions } from './shared/rate-limit/rate-limit';
import { AllExceptionsFilter } from './shared/filters/all-exceptions.filter';
import { ResponseInterceptor } from './shared/interceptors/response.interceptor';
import { WinstonModule } from 'nest-winston';
import { ConfigModule } from '@nestjs/config';
import { envSchema, envValidationOptions } from './config/env.validation';
import { WebhookModule } from './webhook/webhook.module';
import { AdminModule } from './modules/admin/admin.module';
import { ApiClientsModule } from './modules/api-clients/api-clients.module';
import { MoneyModule } from './modules/money/money.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { RidersModule } from './modules/riders/riders.module';
import { BookingsModule } from './modules/bookings/bookings.module';
import { AppointmentsModule } from './modules/bookings/appointments.module';
import { ClientKeyMiddleware } from './modules/api-clients/client-key.middleware';
import { HealthModule } from './modules/health/health.module';
import { RequestIdMiddleware } from './shared/middleware/request-id-middleware';
import { AuthModule, StorefrontModule, VendorModule } from './modules';
import { DigitalModule } from './modules/digital/digital.module';
import { ReviewsModule } from './modules/reviews/reviews.module';
@Module({
  imports: [
    HealthModule,
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envSchema,
      validationOptions: envValidationOptions,
    }),
    AuthModule,
    DatabaseModule,
    StorefrontModule,
    VendorModule,
    WinstonModule,
    WebhookModule,
    AdminModule,
    ReviewsModule,
    ApiClientsModule,
    MoneyModule,
    NotificationsModule,
    BookingsModule,
    AppointmentsModule,
    RidersModule,
    DigitalModule,
    ThrottlerModule.forRoot(rateLimitOptions()),
  ],
  controllers: [AppController],
  providers: [
    // Rate limits run first, before authentication (see shared/rate-limit).
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    {
      provide: APP_INTERCEPTOR,
      useClass: ResponseInterceptor,
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    Logger,
    AppService,
  ],
})
export class AppModule {
  configure(consumer: MiddlewareConsumer) {
    // Order matters: the request context exists before the client is recorded in it.
    consumer.apply(RequestIdMiddleware, ClientKeyMiddleware).forRoutes('*');
  }
}
