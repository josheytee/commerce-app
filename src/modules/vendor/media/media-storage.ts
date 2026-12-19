import { Logger } from '@nestjs/common';
import { PutObjectCommand, DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import * as fs from 'fs/promises';
import * as path from 'path';

export interface StoredObject {
  key: string;
  url: string;
}

/** Where uploaded media lives. */
export interface MediaStorage {
  put(key: string, body: Buffer, contentType: string): Promise<StoredObject>;
  delete(key: string): Promise<void>;
}

/**
 * Files on the API server's disk, served from /uploads. Fine for local
 * development; on hosts with temporary disks (Render) files vanish on
 * every deploy, so use S3 there.
 */
/** Where local uploads are written, and served from (app.setup.ts). */
export function localMediaDir(): string {
  return process.env.MEDIA_LOCAL_DIR || path.join(process.cwd(), 'uploads');
}

export class LocalMediaStorage implements MediaStorage {
  constructor(
    private readonly root = localMediaDir(),
    private readonly baseUrl = process.env.BASE_URL || 'http://localhost:3000',
  ) {}

  async put(key: string, body: Buffer): Promise<StoredObject> {
    const file = this.resolve(key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, body);
    return { key, url: `${this.baseUrl.replace(/\/$/, '')}/uploads/${key}` };
  }

  async delete(key: string): Promise<void> {
    await fs.rm(this.resolve(key), { force: true });
  }

  private resolve(key: string): string {
    const file = path.resolve(this.root, key);
    if (!file.startsWith(path.resolve(this.root) + path.sep)) {
      throw new Error('Invalid media key');
    }
    return file;
  }
}

/**
 * Any S3-compatible bucket: AWS S3, Supabase Storage, Cloudflare R2.
 * The bucket must allow public reads; objects are written without ACLs
 * (Supabase and R2 don't support them).
 *
 * Env: S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
 * S3_ENDPOINT (non-AWS), S3_PUBLIC_BASE_URL (public URL prefix for keys).
 */
export class S3MediaStorage implements MediaStorage {
  private readonly client: S3Client;

  constructor(
    private readonly bucket: string,
    private readonly publicBaseUrl: string,
  ) {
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

  async put(key: string, body: Buffer, contentType: string): Promise<StoredObject> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    return { key, url: `${this.publicBaseUrl.replace(/\/$/, '')}/${key}` };
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

/** MEDIA_STORAGE=s3 selects S3MediaStorage; anything else stores on disk. */
export function mediaStorageFromEnv(): MediaStorage {
  if (process.env.MEDIA_STORAGE === 's3') {
    const bucket = process.env.S3_BUCKET;
    const publicBaseUrl = process.env.S3_PUBLIC_BASE_URL;
    if (!bucket || !publicBaseUrl) {
      throw new Error('MEDIA_STORAGE=s3 needs S3_BUCKET and S3_PUBLIC_BASE_URL');
    }
    return new S3MediaStorage(bucket, publicBaseUrl);
  }
  if (process.env.NODE_ENV === 'production') {
    new Logger('MediaStorage').warn(
      'Uploads are stored on local disk; set MEDIA_STORAGE=s3 if this host has a temporary disk',
    );
  }
  return new LocalMediaStorage();
}
