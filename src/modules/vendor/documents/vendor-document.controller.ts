import {
  Body,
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
import { IsIn, IsString } from 'class-validator';
import { VENDOR_DOCUMENT_TYPES } from 'src/infrastructure';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { documentMaxBytes } from '../media/private-storage';
import { DocumentFile, VendorDocumentService } from './vendor-document.service';

class UploadDocumentDto {
  @IsString()
  @IsIn(VENDOR_DOCUMENT_TYPES as unknown as string[])
  type: string;
}

/** Send a private file: never cached, never rendered as a page. */
export function sendDocument(res: Response, file: DocumentFile) {
  res.set({
    'Content-Type': file.mime,
    'Content-Length': String(file.body.length),
    'Content-Disposition': `inline; filename="${file.name.replace(/"/g, '')}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy':
      "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
  });
  res.end(file.body);
}

/**
 * The business's verification documents. Owners, and staff an owner gave
 * 'vendor:documents' (no default staff role has it).
 */
@ApiTags('Vendor - Verification documents')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@Controller('vendors/:vendorId/documents')
export class VendorDocumentController {
  constructor(private readonly documents: VendorDocumentService) {}

  @Get()
  @Permissions('vendor:documents')
  @ApiOperation({
    summary: 'Documents sent for verification, newest first (owner only)',
  })
  list(@Param('vendorId', ParseIntPipe) vendorId: number) {
    return this.documents.list(vendorId);
  }

  @Post()
  @Permissions('vendor:documents')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: documentMaxBytes(), files: 1, fields: 5 },
    }),
  )
  @ApiOperation({
    summary: 'Upload a document (PDF, JPEG, PNG or WebP) with its type',
  })
  upload(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Body() dto: UploadDocumentDto,
    @UploadedFile() file: Express.Multer.File,
    @Req() req: any,
  ) {
    return this.documents.upload(vendorId, req.user.id, dto.type, file);
  }

  @Get(':documentId/file')
  @Permissions('vendor:documents')
  @ApiOperation({ summary: 'The file itself' })
  async file(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('documentId', ParseIntPipe) documentId: number,
    @Res() res: Response,
  ) {
    sendDocument(res, await this.documents.file(vendorId, documentId));
  }

  @Delete(':documentId')
  @Permissions('vendor:documents')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove a document that is not accepted yet' })
  async remove(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('documentId', ParseIntPipe) documentId: number,
  ) {
    await this.documents.remove(vendorId, documentId);
    return { removed: true };
  }
}
