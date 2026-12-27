import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { imageUploadOptions } from '../media/image-upload';
import { DesignDraftDto } from './design.dto';
import { StorefrontDesignService } from './storefront-design.service';

/**
 * A business's storefront design, for Shop Admin. Members may read it;
 * changing or publishing it needs store:update ("edit stores"), the same
 * permission as the rest of the shop's settings.
 */
@ApiTags('Vendor - Storefront design')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@Controller('vendors/:vendorId/design')
export class StorefrontDesignController {
  constructor(private readonly designs: StorefrontDesignService) {}

  @Get()
  @ApiOperation({
    summary:
      'The draft (and how it looks), the published design, and whether they differ',
  })
  get(@Param('vendorId', ParseIntPipe) vendorId: number) {
    return this.designs.get(vendorId);
  }

  @Put('draft')
  @Permissions('store:update')
  @ApiOperation({
    summary:
      'Save the draft. Customers keep seeing the published design until Publish.',
  })
  saveDraft(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Body() dto: DesignDraftDto,
    @Req() req: any,
  ) {
    return this.designs.saveDraft(
      vendorId,
      dto.settings,
      req.user?.id ?? null,
      dto.base_updated_at,
    );
  }

  @Post('publish')
  @HttpCode(200)
  @Permissions('store:update')
  @ApiOperation({ summary: 'Make the saved draft live, as a new version' })
  publish(@Param('vendorId', ParseIntPipe) vendorId: number, @Req() req: any) {
    return this.designs.publish(vendorId, req.user?.id ?? null);
  }

  @Get('versions')
  @ApiOperation({ summary: 'Published versions, newest first (up to 30)' })
  versions(@Param('vendorId', ParseIntPipe) vendorId: number) {
    return this.designs.versions(vendorId);
  }

  @Post('versions/:version/restore')
  @HttpCode(200)
  @Permissions('store:update')
  @ApiOperation({
    summary:
      'Copy a published version into the draft (publish it to make it live)',
  })
  restore(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('version', ParseIntPipe) version: number,
    @Req() req: any,
  ) {
    return this.designs.restore(vendorId, version, req.user?.id ?? null);
  }

  @Post('images')
  @Permissions('store:update')
  @ApiOperation({
    summary:
      'Upload an image for the design (hero, banner, favicon, share image): JPEG, PNG, GIF or WebP',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { image: { type: 'string', format: 'binary' } },
    },
  })
  @UseInterceptors(FileInterceptor('image', imageUploadOptions()))
  uploadImage(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @UploadedFile() file: Express.Multer.File,
    @Req() req: any,
  ) {
    return this.designs.uploadImage(vendorId, file, req.user.id);
  }
}
