import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Sequelize } from 'sequelize-typescript';
import {
  VENDOR_DOCUMENT_TYPES,
  VendorDocumentModel,
  VendorDocumentType,
} from 'src/infrastructure';
import { NotificationService } from 'src/modules/notifications/notification.service';
import type { AdminActor } from 'src/modules/admin/vendors/admin-vendor.service';
import { note, writeAudit } from 'src/modules/admin/audit';
import {
  detectDocument,
  documentMaxBytes,
  PrivateFileStorage,
  privateStorageFromEnv,
} from '../media/private-storage';

/** How each document type reads in emails and screens. */
export const DOCUMENT_LABELS: Record<VendorDocumentType, string> = {
  cac_certificate: 'CAC certificate',
  business_name_registration: 'business name registration',
  national_id: 'national ID (NIN slip or card)',
  drivers_license: "driver's licence",
  international_passport: 'international passport',
  voters_card: "voter's card",
  utility_bill: 'utility bill',
  other: 'document',
};

/** Most documents a vendor can have on file (not counting removed ones). */
const MAX_DOCUMENTS = 10;

export interface DocumentFile {
  body: Buffer;
  mime: string;
  name: string;
}

/**
 * KYC documents a vendor sends for verification. Files live in private
 * storage; only the owner (vendor routes) and platform staff (admin routes)
 * get them, through the API.
 */
@Injectable()
export class VendorDocumentService {
  private readonly storage: PrivateFileStorage = privateStorageFromEnv();

  constructor(
    private readonly sequelize: Sequelize,
    private readonly notify: NotificationService,
  ) {}

  list(vendorId: number) {
    return VendorDocumentModel.findAll({
      where: { vendor_id: vendorId },
      order: [
        ['created_at', 'DESC'],
        ['id', 'DESC'],
      ],
    });
  }

  async upload(
    vendorId: number,
    userId: number,
    type: string,
    file: Express.Multer.File | undefined,
  ) {
    if (!(VENDOR_DOCUMENT_TYPES as readonly string[]).includes(type)) {
      throw new BadRequestException(
        `type must be one of: ${VENDOR_DOCUMENT_TYPES.join(', ')}`,
      );
    }
    if (!file?.buffer?.length)
      throw new BadRequestException('No file provided');
    if (file.size > documentMaxBytes()) {
      throw new BadRequestException(
        `File too large. Max size is ${Math.floor(documentMaxBytes() / (1024 * 1024))}MB`,
      );
    }
    const kind = detectDocument(file.buffer);
    if (!kind)
      throw new BadRequestException(
        'Only PDF, JPEG, PNG and WebP files are accepted',
      );
    if (
      (await VendorDocumentModel.count({ where: { vendor_id: vendorId } })) >=
      MAX_DOCUMENTS
    ) {
      throw new ConflictException(
        `You can keep up to ${MAX_DOCUMENTS} documents. Remove one first.`,
      );
    }

    // Unguessable key, nothing from the client in it
    const key = `vendor-documents/${vendorId}/${randomUUID()}.${kind.ext}`;
    await this.storage.put(key, file.buffer, kind.mime);
    try {
      return await VendorDocumentModel.create({
        vendor_id: vendorId,
        type: type as VendorDocumentType,
        file_key: key,
        file_name: cleanName(file.originalname, kind.ext),
        mime_type: kind.mime,
        size: file.size,
        status: 'submitted',
        uploaded_by: userId,
      } as any);
    } catch (error) {
      await this.storage.delete(key).catch(() => {});
      throw error;
    }
  }

  /** The vendor takes a document back. Accepted ones stay: they were part of the verification. */
  async remove(vendorId: number, documentId: number) {
    const doc = await this.find(vendorId, documentId);
    if (doc.status === 'accepted') {
      throw new ConflictException(
        'An accepted document stays on file. Upload a newer one instead.',
      );
    }
    await doc.destroy();
    await this.storage.delete(doc.file_key).catch(() => {});
  }

  async file(vendorId: number, documentId: number): Promise<DocumentFile> {
    const doc = await this.find(vendorId, documentId);
    const body = await this.storage.get(doc.file_key).catch(() => {
      throw new NotFoundException('The file is no longer available');
    });
    return {
      body,
      mime: doc.mime_type,
      name: doc.file_name || `document-${doc.id}`,
    };
  }

  /** Staff accept a document, or reject it with a reason the vendor sees. */
  async review(
    vendorId: number,
    documentId: number,
    decision: 'accept' | 'reject',
    actor: AdminActor,
    reason?: string,
  ) {
    if (decision === 'reject' && !note(reason)) {
      throw new BadRequestException(
        'Say why, so the business knows what to send instead',
      );
    }
    await this.sequelize.transaction(async (transaction) => {
      const doc = await VendorDocumentModel.findOne({
        where: { id: documentId, vendor_id: vendorId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!doc) throw new NotFoundException('Document not found');
      const before = { status: doc.status };
      await doc.update(
        {
          status: decision === 'accept' ? 'accepted' : 'rejected',
          review_note: note(reason),
          reviewed_by: actor.userId,
          reviewed_at: new Date(),
        },
        { transaction },
      );
      await writeAudit(
        actor,
        `vendor.document_${decision}`,
        'vendor',
        vendorId,
        before,
        {
          document_id: doc.id,
          type: doc.type,
          status: doc.status,
          reason: note(reason),
        },
        transaction,
      );
      if (decision === 'reject') {
        await this.notify.toVendor(
          vendorId,
          'document.rejected',
          {
            document_label: DOCUMENT_LABELS[doc.type] ?? 'document',
            reason: note(reason),
          },
          `document.rejected:${doc.id}`,
          transaction,
        );
      }
    });
    return this.find(vendorId, documentId);
  }

  private async find(vendorId: number, documentId: number) {
    const doc = await VendorDocumentModel.findOne({
      where: { id: documentId, vendor_id: vendorId },
    });
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }
}

/** A display name for downloads: no paths or odd characters, the real extension. */
function cleanName(original: string | undefined, ext: string): string {
  const base = (original ?? '')
    .split(/[\\/]/)
    .pop()!
    .replace(/\.[^.]*$/, '')
    .replace(/[^\w .()-]+/g, '')
    .trim()
    .slice(0, 120);
  return `${base || 'document'}.${ext}`;
}
