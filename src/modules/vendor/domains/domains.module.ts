import { Global, Module } from '@nestjs/common';
import { UserVendorRoleModule } from 'src/modules/user/user-vendor-role/user-vendor-role.module';
import { DNS_LOOKUP, NodeDnsLookup } from './dns-lookup';
import { DomainsController } from './domains.controller';
import { DomainsService } from './domains.service';
import { DOMAIN_PROVIDER } from './providers/domain-provider';
import { ManualDomainProvider } from './providers/manual.provider';
import { VercelDomainProvider } from './providers/vercel.provider';
import { PublicHostsController } from './public-hosts.controller';

/**
 * Custom shop domains. Global: CORS, API client keys, checkout and the
 * storefront design all ask it about hostnames. DOMAIN_PROVIDER picks where
 * the storefront is hosted: 'vercel' (API) or 'manual' (default).
 */
@Global()
@Module({
  imports: [UserVendorRoleModule],
  providers: [
    { provide: DNS_LOOKUP, useFactory: () => new NodeDnsLookup() },
    {
      provide: DOMAIN_PROVIDER,
      inject: [DNS_LOOKUP],
      useFactory: (dns: NodeDnsLookup) =>
        process.env.DOMAIN_PROVIDER === 'vercel'
          ? new VercelDomainProvider()
          : new ManualDomainProvider(dns),
    },
    DomainsService,
  ],
  controllers: [DomainsController, PublicHostsController],
  exports: [DomainsService],
})
export class DomainsModule {}
