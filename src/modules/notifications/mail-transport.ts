import { Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Where emails go. Swapped for a fake in tests. */
export abstract class MailTransport {
  abstract send(message: MailMessage): Promise<void>;
}

export function maskEmail(address: string): string {
  const [user, domain] = address.split('@');
  if (!domain) return '***';
  return `${user.slice(0, 2)}***@${domain}`;
}

/** Any SMTP server: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_SECURE, MAIL_FROM. */
export class SmtpMailTransport extends MailTransport {
  private readonly transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
    // Message content is ours; never let it pull in files or URLs.
    disableFileAccess: true,
    disableUrlAccess: true,
  });

  async send(m: MailMessage): Promise<void> {
    await this.transporter.sendMail({
      from: process.env.MAIL_FROM,
      to: m.to,
      subject: m.subject,
      text: m.text,
      html: m.html,
    });
  }
}

/** No SMTP configured (development): log that an email would be sent. */
export class LogMailTransport extends MailTransport {
  private readonly logger = new Logger('Mail');

  async send(m: MailMessage): Promise<void> {
    this.logger.log(`[not sent: SMTP_HOST unset] to=${maskEmail(m.to)} subject="${m.subject}"`);
  }
}

export function createMailTransport(): MailTransport {
  return process.env.SMTP_HOST ? new SmtpMailTransport() : new LogMailTransport();
}
