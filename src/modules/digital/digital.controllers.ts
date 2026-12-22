import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import { AuthenticatedRequest, requireCustomerId } from 'src/modules/auth';
import { Public } from 'src/modules/auth/decorators/public.decorator';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { OwnedChildren } from 'src/modules/user/permission/vendor-scope.decorator';
import { DigitalDownloadService } from './digital-download.service';
import {
  digitalFileMaxBytes,
  DigitalFileService,
} from './digital-file.service';

/** The files buyers of a digital product download, per variant. */
@ApiTags('Vendor - Digital files')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@OwnedChildren({ from: 'product', param: 'productId' })
@Controller('vendors/:vendorId/products/:productId/files')
export class VendorDigitalFileController {
  constructor(private readonly files: DigitalFileService) {}

  @Get()
  @Permissions('product:view')
  @ApiOperation({
    summary: "The product's download files, each with its variant",
  })
  list(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('productId', ParseIntPipe) productId: number,
  ) {
    return this.files.list(vendorId, productId);
  }

  @Post('variants/:variantId')
  @Permissions('product:update')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: digitalFileMaxBytes(), files: 1, fields: 2 },
    }),
  )
  @ApiOperation({
    summary: 'Add a file buyers of this variant download (any type)',
  })
  upload(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('productId', ParseIntPipe) productId: number,
    @Param('variantId', ParseIntPipe) variantId: number,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.files.upload(vendorId, productId, variantId, file);
  }

  @Delete(':fileId')
  @Permissions('product:update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Remove a file, for every buyer (upload the new one first to replace it)',
  })
  async remove(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('productId', ParseIntPipe) productId: number,
    @Param('fileId', ParseIntPipe) fileId: number,
  ) {
    await this.files.remove(vendorId, productId, fileId);
    return { removed: true };
  }
}

/** A buyer's downloads, on their order. */
@ApiTags('Customer · Orders')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard)
@Controller('orders/:orderId/downloads')
export class CustomerDownloadController {
  constructor(private readonly downloads: DigitalDownloadService) {}

  @Get()
  @ApiOperation({ summary: "The order's digital items and their files" })
  list(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', ParseIntPipe) orderId: number,
  ) {
    return this.downloads.forOrder(requireCustomerId(req), orderId);
  }

  @Post(':fileId/link')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'A link to the file that works for ten minutes (path is relative to the API origin)',
  })
  link(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Param('fileId', ParseIntPipe) fileId: number,
  ) {
    return this.downloads.createLink(requireCustomerId(req), orderId, fileId);
  }
}

/** The file behind a download link. The token in the path is the permission. */
@ApiTags('Customer · Orders')
@Controller('downloads')
export class DownloadController {
  constructor(private readonly downloads: DigitalDownloadService) {}

  @Public()
  @Get(':token')
  @ApiOperation({
    summary:
      'Download a file (link from POST orders/:id/downloads/:fileId/link)',
  })
  async download(@Param('token') token: string, @Res() res: Response) {
    const { file, body } = await this.downloads.download(token);
    const ascii = file.file_name
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/["\\]/g, '');
    res.set({
      'Content-Type': file.mime_type,
      'Content-Length': String(body.length),
      'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.file_name)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Referrer-Policy': 'no-referrer',
    });
    res.end(body);
  }
}
