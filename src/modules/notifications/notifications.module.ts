import { Global, Module } from '@nestjs/common';
import { createMailTransport, MailTransport } from './mail-transport';
import { NotificationService } from './notification.service';

@Global()
@Module({
  providers: [{ provide: MailTransport, useFactory: createMailTransport }, NotificationService],
  exports: [NotificationService],
})
export class NotificationsModule {}
