import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  DigitalFileModel,
  ProductModel,
  ProductVariantModel,
} from 'src/infrastructure';
import {
  PrivateFileStorage,
  privateStorageFromEnv,
} from 'src/modules/vendor/media/private-storage';

/** Largest file accepted, in bytes (env DIGITAL_FILE_MAX_BYTES, default 100 MB). */
export function digitalFileMaxBytes(): number {
  const value = Number(process.env.DIGITAL_FILE_MAX_BYTES);
  return Number.isFinite(value) && value > 0 ? value : 100 * 1024 * 1024;
}

/** Most files one variant can have. */
export const MAX_FILES_PER_VARIANT = 10;

/** What vendors and buyers see of a file (never its storage key). */
export function fileView(f: DigitalFileModel) {
  return {
    id: f.id,
    variant_id: f.variant_id,
    file_name: f.file_name,
    mime_type: f.mime_type,
    size_bytes: Number(f.size_bytes),
    created_at: f.created_at,
  };
}

/** A safe file name: no path, no control characters, at most 200 characters. */
export function cleanFileName(name: string | undefined): string {
  // Multer reads the name as latin1; most browsers send UTF-8
  const utf8 = Buffer.from(name ?? '', 'latin1').toString('utf8');
  const base =
    (utf8.includes('\uFFFD') ? (name ?? '') : utf8).split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = base
    .replace(/[\u0000-\u001f\u007f"]/g, '')
    .trim()
    .slice(-200);
  return clean || 'download';
}

/** The type the browser sent, if it looks like one; otherwise a plain binary file. */
export function cleanMimeType(type: string | undefined): string {
  return type && /^[\w.+-]+\/[\w.+-]+$/.test(type) && type.length <= 120
    ? type.toLowerCase()
    : 'application/octet-stream';
}

/**
 * The files buyers of a digital variant download. Vendors (product:update)
 * add and remove them; the files live in private storage. Removing a file
 * removes it for everyone, buyers who already paid included: to replace a
 * file, upload the new one and remove the old.
 */
@Injectable()
export class DigitalFileService {
  readonly storage: PrivateFileStorage = privateStorageFromEnv();

  /** Every file of a product, oldest first, with its variant. */
  async list(vendorId: number, productId: number) {
    await this.product(vendorId, productId);
    const files = await DigitalFileModel.findAll({
      where: { vendor_id: vendorId, product_id: productId },
      order: [['id', 'ASC']],
    });
    return files.map(fileView);
  }

  async upload(
    vendorId: number,
    productId: number,
    variantId: number,
    file: Express.Multer.File | undefined,
  ) {
    const product = await this.product(vendorId, productId);
    if (product.product_type !== 'digital') {
      throw new BadRequestException(
        'Only digital products have files to download',
      );
    }
    const variant = await ProductVariantModel.findOne({
      where: { id: variantId, product_id: productId },
      attributes: ['id'],
    });
    if (!variant)
      throw new NotFoundException('This product has no such variant');
    if (!file?.buffer?.length)
      throw new BadRequestException('Choose a file to upload');
    if (file.size > digitalFileMaxBytes()) {
      throw new BadRequestException(
        `Files can be up to ${Math.floor(digitalFileMaxBytes() / 1024 / 1024)} MB`,
      );
    }
    const count = await DigitalFileModel.count({
      where: { variant_id: variantId },
    });
    if (count >= MAX_FILES_PER_VARIANT) {
      throw new BadRequestException(
        `A variant can have up to ${MAX_FILES_PER_VARIANT} files. Remove one first.`,
      );
    }

    const mime = cleanMimeType(file.mimetype);
    const key = `digital/${vendorId}/${productId}/${randomUUID()}`;
    await this.storage.put(key, file.buffer, mime);
    try {
      const created = await DigitalFileModel.create({
        vendor_id: vendorId,
        product_id: productId,
        variant_id: variantId,
        storage_key: key,
        file_name: cleanFileName(file.originalname),
        mime_type: mime,
        size_bytes: file.size,
      } as any);
      return fileView(created);
    } catch (err) {
      await this.storage.delete(key).catch(() => undefined);
      throw err;
    }
  }

  async remove(vendorId: number, productId: number, fileId: number) {
    const file = await DigitalFileModel.findOne({
      where: { id: fileId, vendor_id: vendorId, product_id: productId },
    });
    if (!file) throw new NotFoundException('File not found');
    await file.destroy();
    await this.storage.delete(file.storage_key).catch(() => undefined);
  }

  /** Variant ids (of those given) that have no file yet: buyers would get nothing. */
  async variantsWithoutFiles(
    variantIds: number[],
    transaction?: any,
  ): Promise<Set<number>> {
    if (!variantIds.length) return new Set();
    const rows = await DigitalFileModel.findAll({
      where: { variant_id: variantIds },
      attributes: ['variant_id'],
      transaction,
    });
    const withFiles = new Set(rows.map((r) => r.variant_id));
    return new Set(variantIds.filter((id) => !withFiles.has(id)));
  }

  private async product(vendorId: number, productId: number) {
    const product = await ProductModel.findOne({
      where: { id: productId, vendor_id: vendorId },
      attributes: ['id', 'product_type'],
    });
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }
}
