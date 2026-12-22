import { Module } from '@nestjs/common';
import {
  CustomerDownloadController,
  DownloadController,
  VendorDigitalFileController,
} from './digital.controllers';
import { DigitalDownloadService } from './digital-download.service';
import { DigitalFileService } from './digital-file.service';

/** Digital products: the files vendors attach per variant, and buyers' downloads. */
@Module({
  controllers: [
    VendorDigitalFileController,
    CustomerDownloadController,
    DownloadController,
  ],
  providers: [DigitalFileService, DigitalDownloadService],
  exports: [DigitalFileService],
})
export class DigitalModule {}
