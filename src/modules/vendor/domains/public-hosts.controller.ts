import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { DomainsService } from './domains.service';

/**
 * For the storefront's request router: which shop answers on a hostname.
 * Only active domains of businesses that can sell; anything else is 404.
 */
@ApiTags('Storefront - Hosts')
@Controller('storefront/hosts')
export class PublicHostsController {
  constructor(private readonly domains: DomainsService) {}

  @Get(':hostname')
  @ApiOperation({
    summary: 'The shop a custom domain belongs to, and its main domain',
  })
  async resolve(@Param('hostname') hostname: string) {
    const found = await this.domains.resolveHost(hostname);
    if (!found) throw new NotFoundException('No shop on this domain');
    return found;
  }
}
