import { Module } from '@nestjs/common';
import { LinkEventsController } from './link-events.controller';

@Module({ controllers: [LinkEventsController] })
export class PublicLinksModule {}
