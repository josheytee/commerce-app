import { Logger } from '@nestjs/common';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import * as fs from 'fs/promises';
import * as path from 'path';
import { localMediaDir } from './media-storage';

/**
 * Files only the API hands out (vendor KYC documents): never at a public
 * URL. Callers check who may read a file and stream it themselves.
 */
export interface PrivateFileStorage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

/** On the API server's disk, outside the public /uploads folder. */
export function privateFilesDir(): string {
  return (
    process.env.PRIVATE_FILES_DIR ||
    path.join(process.cwd(), 'storage', 'private')
  );
}

export class LocalPrivateStorage implements PrivateFileStorage {
  constructor(private readonly root = privateFilesDir()) {
    const publicRoot = path.resolve(localMediaDir());
    const mine = path.resolve(root);
    if (mine === publicRoot || mine.startsWith(publicRoot + path.sep)) {
      throw new Error(
        'PRIVATE_FILES_DIR must not be inside the public uploads folder',
      );
    }
  }

  async put(key: string, body: Buffer): Promise<void> {
    const file = this.resolve(key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, body);
  }

  get(key: string): Promise<Buffer> {
    return fs.readFile(this.resolve(key));
  }

  async delete(key: string): Promise<void> {
    await fs.rm(this.resolve(key), { force: true });
  }

  private resolve(key: string): string {
    const file = path.resolve(this.root, key);
    if (!file.startsWith(path.resolve(this.root) + path.sep))
      throw new Error('Invalid file key');
    return file;
  }
}

/** A bucket WITHOUT public reads (S3_PRIVATE_BUCKET), same S3 credentials as media. */
export class S3PrivateStorage implements PrivateFileStorage {
  private readonly client: S3Client;

  constructor(private readonly bucket: string) {
    this.client = new S3Client({
      region: process.env.S3_REGION || 'us-east-1',
      endpoint: process.env.S3_ENDPOINT || undefined,
      forcePathStyle: !!process.env.S3_ENDPOINT,
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
      },
    });
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'private, no-store',
      }),
    );
  }

  async get(key: string): Promise<Buffer> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    return Buffer.from(await (res.Body as any).transformToByteArray());
  }

  async delete(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }
}

/**
 * S3_PRIVATE_BUCKET selects a private bucket; otherwise files go on disk.
 * The public media bucket is never used: anyone could read them there.
 */
export function privateStorageFromEnv(): PrivateFileStorage {
  if (process.env.S3_PRIVATE_BUCKET)
    return new S3PrivateStorage(process.env.S3_PRIVATE_BUCKET);
  if (process.env.NODE_ENV === 'production') {
    new Logger('PrivateStorage').warn(
      'Vendor documents are stored on local disk; set S3_PRIVATE_BUCKET if this host has a temporary disk',
    );
  }
  return new LocalPrivateStorage();
}

/** Largest document accepted, in bytes (env DOCUMENT_MAX_BYTES, default 10 MB). */
export function documentMaxBytes(): number {
  const value = Number(process.env.DOCUMENT_MAX_BYTES);
  return Number.isFinite(value) && value > 0 ? value : 10 * 1024 * 1024;
}

export interface DetectedDocument {
  mime: 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp';
  ext: 'pdf' | 'jpg' | 'png' | 'webp';
}

/** PDF, JPEG, PNG or WebP, from the file's first bytes (never its name or Content-Type). */
export function detectDocument(
  buffer: Buffer | undefined,
): DetectedDocument | null {
  if (!buffer || buffer.length < 12) return null;
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-')
    return { mime: 'application/pdf', ext: 'pdf' };
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff)
    return { mime: 'image/jpeg', ext: 'jpg' };
  if (
    buffer
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return { mime: 'image/png', ext: 'png' };
  }
  if (
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}
