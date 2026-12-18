// media-upload.service.ts
import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
// import { MediaModel } from './models/media.model';
// import { MediaTypeEnum } from './models/media-type.enum';
import { v4 as uuidv4 } from 'uuid';
import { assertImage } from '../image-upload';
import { MediaStorage, mediaStorageFromEnv } from '../media-storage';
import { MediaTypeEnum } from 'src/shared';
import { MediaModel } from 'src/infrastructure';

@Injectable()
export class MediaUploadService {
    private readonly storage: MediaStorage = mediaStorageFromEnv();

    constructor(
        @InjectModel(MediaModel)
        private mediaModel: typeof MediaModel,
    ) { }

    async uploadAndSave(
        file: Express.Multer.File,
        entityType: string,
        entityId: number,
        mediaType: MediaTypeEnum,
        userId: number,
    ): Promise<MediaModel> {
        if (!file) {
            throw new BadRequestException('No file provided');
        }

        // The real type from the file's bytes; never the client's claims.
        const image = assertImage(file);
        const key = `${safeSegment(entityType)}/${Number(entityId)}/${uuidv4()}.${image.ext}`;
        const stored = await this.storage.put(key, file.buffer, image.mime);

        // Create media record in database
        const media = await this.mediaModel.create({
            url: stored.url,
            key: stored.key,
            // No resized copies are made yet; point at the original rather
            // than at files that don't exist.
            thumbnail_url: stored.url,
            medium_url: stored.url,
            alt_text: displayName(file.originalname),
            title: displayName(file.originalname),
            type: mediaType,
            entity_type: entityType,
            entity_id: entityId,
            file_size: file.size,
            mime_type: image.mime,
            uploaded_by: userId,
            metadata: { originalName: displayName(file.originalname) },
        });

        return media;
    }

    /** Delete a media record and its stored file. */
    async remove(media: MediaModel): Promise<void> {
        if (media.key) {
            await this.storage.delete(media.key).catch(() => undefined);
        }
        await media.destroy();
    }
}

/** A path segment from a trusted-ish name: letters, digits, - and _ only. */
function safeSegment(value: string): string {
    return String(value).replace(/[^a-zA-Z0-9_-]/g, '') || 'media';
}

/** The client's file name, trimmed for display (never used as a path). */
function displayName(name: string | undefined): string {
    return String(name ?? '').replace(/[\u0000-\u001f]/g, '').slice(0, 200);
}
