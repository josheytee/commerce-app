import { Module } from '@nestjs/common';
import { VendorDocumentController } from './vendor-document.controller';
import { VendorDocumentService } from './vendor-document.service';

/** Vendors' verification documents (the admin module reviews them). */
@Module({
  controllers: [VendorDocumentController],
  providers: [VendorDocumentService],
  exports: [VendorDocumentService],
})
export class VendorDocumentsModule {}
