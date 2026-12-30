import {
  Controller,
  Get,
  HttpStatus,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiClientModel, VendorModel } from 'src/infrastructure';
import { RequestClient } from 'src/shared/logging/request-context';

/**
 * Which application the request's X-Client-Key belongs to, so a developer
 * can check a key before building on it (the Developer Portal's "Connect").
 * Says nothing the key holder doesn't already have: never the secret's
 * hint, the allowed origins or who created it.
 */
@ApiTags('Vendor - API clients')
@Controller('api-clients')
export class CurrentApiClientController {
  @Get('current')
  @ApiOperation({
    summary: 'The API client of the X-Client-Key sent (check a key)',
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        message: 'Fetched successfully',
        data: {
          name: 'Mega Fashion storefront',
          kind: 'publishable',
          vendor: {
            id: 26,
            name: 'Mega Fashion & Apparel Shop',
            slug: 'mega-fashion--apparel-shop',
          },
          rate_limit_per_minute: 600,
        },
      },
    },
  })
  async current(@Req() req: { apiClient?: RequestClient }) {
    const client = req.apiClient;
    if (!client) {
      throw new UnauthorizedException({
        statusCode: HttpStatus.UNAUTHORIZED,
        errorCode: 'CLIENT_KEY_REQUIRED',
        message: 'Send your API client key in the X-Client-Key header',
      });
    }
    const row = await ApiClientModel.findByPk(client.id, {
      attributes: ['id', 'name'],
    });
    const vendor = client.vendorId
      ? await VendorModel.findByPk(client.vendorId, {
          attributes: ['id', 'business_name', 'slug'],
        })
      : null;
    return {
      name: row?.name ?? null,
      kind: client.kind,
      vendor: vendor
        ? { id: vendor.id, name: vendor.business_name, slug: vendor.slug }
        : null,
      rate_limit_per_minute:
        client.rateLimitPerMinute ??
        Number(process.env.API_CLIENT_RATE_LIMIT_PER_MINUTE || 600),
    };
  }
}
