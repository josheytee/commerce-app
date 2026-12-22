import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import {
  LINK_EVENTS,
  LINK_RESOURCES,
  SHARE_PLATFORMS,
  recordLinkEvent,
} from './link-events';

// Campaign tags as people write them: letters, digits and - _ . + space %
const UTM = /^[\w.\-+ %]{1,100}$/;

class LinkEventDto {
  @IsIn(LINK_EVENTS as unknown as string[])
  event: (typeof LINK_EVENTS)[number];

  @IsIn(LINK_RESOURCES as unknown as string[])
  resource_type: (typeof LINK_RESOURCES)[number];

  @Type(() => Number)
  @IsInt()
  @Min(1)
  resource_id: number;

  @IsOptional()
  @IsIn(SHARE_PLATFORMS as unknown as string[])
  platform?: string;

  /** Only the referring site's host name, e.g. l.instagram.com */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Matches(/^[a-z0-9.-]+$/i)
  referrer_host?: string;

  @IsOptional() @IsString() @Matches(UTM) utm_source?: string;
  @IsOptional() @IsString() @Matches(UTM) utm_medium?: string;
  @IsOptional() @IsString() @Matches(UTM) utm_campaign?: string;
}

@ApiTags('Storefront - Links')
@Controller('link-events')
export class LinkEventsController {
  @Post()
  @HttpCode(204)
  @ApiOperation({
    summary:
      'Count a share click or a visit from a shared link (no personal data)',
    description:
      'share: someone opened a share option (platform). visit: someone landed from another site or a tagged link (referrer host, UTM tags).',
  })
  async record(@Body() dto: LinkEventDto): Promise<void> {
    await recordLinkEvent(dto);
  }
}
