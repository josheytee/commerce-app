import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { AdminActor, AdminVendorService } from './admin-vendor.service';
import { AdminVendorFilterDto, AdminVendorQueryDto, DocumentReasonDto, VendorCommissionDto, VendorDecisionDto, VendorReasonDto } from './admin-vendor.dto';
import { Response } from 'express';
import { VendorDocumentService } from 'src/modules/vendor/documents/vendor-document.service';
import { sendDocument } from 'src/modules/vendor/documents/vendor-document.controller';

function actor(req: Request): AdminActor {
  return {
    userId: (req as any).user.id,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  };
}

@ApiTags('Admin - Vendor verification')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin/vendors')
export class AdminVendorController {
  constructor(
    private readonly vendors: AdminVendorService,
    private readonly documents: VendorDocumentService,
  ) {}

  @Get(':id/documents')
  @ApiOperation({ summary: 'Verification documents the business sent, newest first' })
  listDocuments(@Param('id', ParseIntPipe) id: number) {
    return this.documents.list(id);
  }

  @Get(':id/documents/:documentId/file')
  @ApiOperation({ summary: 'The document file (private: only staff and the owner can get it)' })
  async documentFile(
    @Param('id', ParseIntPipe) id: number,
    @Param('documentId', ParseIntPipe) documentId: number,
    @Res() res: Response,
  ) {
    sendDocument(res, await this.documents.file(id, documentId));
  }

  @Post(':id/documents/:documentId/accept')
  @HttpCode(HttpStatus.OK)
  acceptDocument(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Param('documentId', ParseIntPipe) documentId: number,
    @Body() body: VendorDecisionDto,
  ) {
    return this.documents.review(id, documentId, 'accept', actor(req), body.reason);
  }

  @Post(':id/documents/:documentId/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Ask for a new document: the vendor is emailed the reason' })
  rejectDocument(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Param('documentId', ParseIntPipe) documentId: number,
    @Body() body: DocumentReasonDto,
  ) {
    return this.documents.review(id, documentId, 'reject', actor(req), body.reason);
  }

  @Get()
  @ApiOperation({
    summary: 'Vendors by status (default: waiting for verification)',
    description: 'Filter by search, category, joined date (Lagos days), documents waiting for review and open product reports.',
  })
  list(@Query() q: AdminVendorQueryDto) {
    return this.vendors.list(q);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Business counts for the Businesses page cards',
    description: 'Businesses matching search, category and joined date: by status, with documents to review, with open product reports.',
  })
  summary(@Query() q: AdminVendorFilterDto) {
    return this.vendors.summary(q);
  }

  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.vendors.get(id);
  }

  @Get(':id/history')
  @ApiOperation({ summary: 'Verification decisions for this vendor' })
  history(@Param('id', ParseIntPipe) id: number) {
    return this.vendors.history(id);
  }

  @Post(':id/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify: the vendor can sell' })
  verify(@Req() req: Request, @Param('id', ParseIntPipe) id: number, @Body() body: VendorDecisionDto) {
    return this.vendors.decide(id, 'verify', actor(req), body.reason);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject a pending vendor' })
  reject(@Req() req: Request, @Param('id', ParseIntPipe) id: number, @Body() body: VendorReasonDto) {
    return this.vendors.decide(id, 'reject', actor(req), body.reason);
  }

  @Post(':id/suspend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Suspend an active vendor: its products leave the storefront' })
  suspend(@Req() req: Request, @Param('id', ParseIntPipe) id: number, @Body() body: VendorReasonDto) {
    return this.vendors.decide(id, 'suspend', actor(req), body.reason);
  }

  @Post(':id/reinstate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Lift a suspension' })
  reinstate(@Req() req: Request, @Param('id', ParseIntPipe) id: number, @Body() body: VendorDecisionDto) {
    return this.vendors.decide(id, 'reinstate', actor(req), body.reason);
  }

  @Patch(':id/commission')
  @ApiOperation({ summary: "Set the vendor's commission rate (null: platform default). Applies to new orders." })
  commission(@Req() req: Request, @Param('id', ParseIntPipe) id: number, @Body() body: VendorCommissionDto) {
    return this.vendors.setCommission(id, body.rate, actor(req), body.reason);
  }
}
