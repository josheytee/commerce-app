import { Global, Module } from '@nestjs/common';
import { ApiClientService } from './api-client.service';
import { VendorApiClientController } from './vendor-api-client.controller';
import { AdminApiClientController } from './admin-api-client.controller';
import { ClientKeyMiddleware } from './client-key.middleware';
import { CurrentApiClientController } from './current-api-client.controller';

/** Headless API clients: keys, origins, per-client limits. */
@Global()
@Module({
  controllers: [
    VendorApiClientController,
    AdminApiClientController,
    CurrentApiClientController,
  ],
  providers: [ApiClientService, ClientKeyMiddleware],
  exports: [ApiClientService, ClientKeyMiddleware],
})
export class ApiClientsModule {}
