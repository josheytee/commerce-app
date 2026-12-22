import { BadRequestException } from '@nestjs/common';
import { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';

/** Largest image accepted, in bytes (env IMAGE_MAX_BYTES, default 5 MB). */
export function imageMaxBytes(): number {
  const value = Number(process.env.IMAGE_MAX_BYTES);
  return Number.isFinite(value) && value > 0 ? value : 5 * 1024 * 1024;
}

/**
 * Options for every image FileInterceptor/FilesInterceptor. Multer stops
 * reading at the size limit (413) instead of buffering whatever is sent.
 */
export function imageUploadOptions(maxFiles = 1): MulterOptions {
  return { limits: { fileSize: imageMaxBytes(), files: maxFiles, fields: 20 } };
}

export interface DetectedImage {
  mime: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  ext: 'jpg' | 'png' | 'gif' | 'webp';
}

/**
 * The image type from the file's first bytes. The client's Content-Type
 * and file name are never trusted: they decide nothing about how the file
 * is stored or served.
 */
export function detectImage(buffer: Buffer | undefined): DetectedImage | null {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { mime: 'image/png', ext: 'png' };
  }
  const head6 = buffer.subarray(0, 6).toString('latin1');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return { mime: 'image/gif', ext: 'gif' };
  }
  if (
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

/** Validate an uploaded image; returns its real type. */
export function assertImage(file: Express.Multer.File | undefined): DetectedImage {
  if (!file?.buffer?.length) throw new BadRequestException('No file provided');
  if (file.size > imageMaxBytes()) {
    throw new BadRequestException(
      `File too large. Max size is ${Math.floor(imageMaxBytes() / (1024 * 1024))}MB`,
    );
  }
  const image = detectImage(file.buffer);
  if (!image) {
    throw new BadRequestException('Only JPEG, PNG, GIF and WebP images are accepted');
  }
  return image;
}
