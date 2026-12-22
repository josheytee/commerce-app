import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { Op } from 'sequelize';
import * as bcrypt from 'bcryptjs';
import { Sequelize } from 'sequelize-typescript';
import { UserRepository } from 'src/infrastructure/database/repositories';
import { CustomerRepository } from 'src/infrastructure/database/repositories/customer.repository';
import { AuditLogModel, PasswordResetModel, UserModel } from 'src/infrastructure';
import { NotificationService } from 'src/modules/notifications/notification.service';
import { ClientInfo, IssuedTokens, SessionService } from './session/session.service';
import { RegisterDto } from './dto/requests';

/** Minutes a reset link works. */
export function passwordResetTtlMinutes(): number {
  const n = Number(process.env.PASSWORD_RESET_TTL_MINUTES || 30);
  return Number.isFinite(n) && n > 0 ? n : 30;
}
/** At most one reset email per account per this many seconds. */
const RESET_RESEND_SECONDS = 60;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** A real bcrypt hash of a random string, compared when the email is unknown. */
const DUMMY_HASH = bcrypt.hashSync(`no-such-user-${Math.random()}`, 10);

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly userRepository: UserRepository,
    private readonly customerRepository: CustomerRepository,
    private readonly sessionService: SessionService,
    private readonly sequelize: Sequelize,
    private readonly notify: NotificationService,
  ) {}

  /**
   * Email a reset link if the address has an account. Callers always get the
   * same answer, so this can't be used to find accounts. A new link
   * replaces any earlier one.
   */
  async forgotPassword(email: string, client: ClientInfo = {}): Promise<void> {
    const user = await this.userRepository.findOne({ where: { email } });
    if (!user) {
      // Roughly the work of the real path.
      sha256(randomBytes(32).toString('base64url'));
      return;
    }
    await this.sequelize.transaction(async (t) => {
      await UserModel.findByPk(user.id, { attributes: ['id'], transaction: t, lock: t.LOCK.UPDATE });
      const recent = await PasswordResetModel.count({
        where: { user_id: user.id, created_at: { [Op.gt]: new Date(Date.now() - RESET_RESEND_SECONDS * 1000) } },
        transaction: t,
      });
      if (recent > 0) return; // one email a minute, however often it is asked for

      const secret = randomBytes(32).toString('base64url');
      const minutes = passwordResetTtlMinutes();
      await PasswordResetModel.destroy({ where: { user_id: user.id }, transaction: t });
      await PasswordResetModel.create(
        {
          user_id: user.id,
          token: sha256(secret),
          expires_at: new Date(Date.now() + minutes * 60_000),
          requested_ip: client.ip?.slice(0, 45) ?? null,
        } as any,
        { transaction: t },
      );
      const base = process.env.PASSWORD_RESET_URL || `${process.env.APP_URL ?? ''}/reset-password`;
      await this.notify.toUser(
        user.id,
        'auth.password_reset',
        { minutes, url: `${base}?token=${secret}`, __secret: ['url'] },
        t,
      );
    });
  }

  /**
   * Set a new password with a reset link's token. The link then stops
   * working and every session of the account is signed out.
   */
  async resetPassword(token: string, password: string, client: ClientInfo = {}): Promise<void> {
    const userId = await this.sequelize.transaction(async (t) => {
      const reset = await PasswordResetModel.findOne({
        where: { token: sha256(token) },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (!reset || new Date(reset.expires_at).getTime() <= Date.now()) {
        throw new BadRequestException('Invalid or expired reset link');
      }
      const user = await UserModel.findByPk(reset.user_id, { transaction: t });
      if (!user) throw new BadRequestException('Invalid or expired reset link');

      await user.update({ password_hash: await bcrypt.hash(password, 10) } as any, { transaction: t });
      await PasswordResetModel.destroy({ where: { user_id: user.id }, transaction: t });
      await AuditLogModel.create(
        {
          user_id: user.id,
          action: 'user.password_reset',
          entity: 'user',
          entity_id: user.id,
          ip_address: client.ip?.slice(0, 45),
          user_agent: client.userAgent,
        } as any,
        { transaction: t },
      );
      await this.notify.toUser(user.id, 'auth.password_changed', {}, t);
      return user.id;
    });
    const sessions = await this.sessionService.revokeAllForUser(userId);
    this.logger.log(`Password reset for user ${userId}; ${sessions} session(s) signed out`);
  }

  /** Used by the bearer-token guard: the user for a live access token. */
  async validateToken(token: string): Promise<UserModel | null> {
    return this.sessionService.userForAccessToken(token);
  }

  /**
   * Check an email and password. Takes the same time whether or not the
   * email exists, so login can't be used to find accounts.
   */
  async validateUser(email: string, password: string): Promise<UserModel | null> {
    const user = await this.userRepository.findOne({ where: { email } });
    const ok = await bcrypt.compare(String(password ?? ''), user?.password_hash ?? DUMMY_HASH);
    return user && ok ? user : null;
  }

  async login(user: UserModel, client: ClientInfo = {}): Promise<IssuedTokens> {
    await this.userRepository.update(user.id, { last_login: new Date() } as any);
    return this.sessionService.issue(user.id, client);
  }

  refresh(refreshToken: string, client: ClientInfo = {}): Promise<IssuedTokens> {
    return this.sessionService.refresh(refreshToken, client);
  }

  logout(accessToken: string): Promise<void> {
    return this.sessionService.revokeByAccessToken(accessToken);
  }

  logoutEverywhere(userId: number): Promise<number> {
    return this.sessionService.revokeAllForUser(userId);
  }

  /** Create a user with a customer profile, and log them in. */
  async register(
    dto: RegisterDto,
    client: ClientInfo = {},
  ): Promise<IssuedTokens & { user: UserModel }> {
    const existing = await this.userRepository.findOne({
      where: { email: dto.email },
    });
    if (existing) {
      throw new ConflictException('An account with this email already exists');
    }

    const [first, ...rest] = (dto.name ?? '').trim().split(/\s+/);
    const firstName = dto.first_name ?? first;
    const lastName = dto.last_name ?? (rest.join(' ') || null);
    const username = dto.username ?? (await this.uniqueUsername(dto.email));

    const user = await this.sequelize.transaction(async (transaction) => {
      const created = await this.userRepository.createWithTransaction(
        {
          username,
          first_name: firstName,
          last_name: lastName,
          email: dto.email,
          gender: dto.gender,
          phone_number: dto.phone_number,
          password_hash: await bcrypt.hash(dto.password, 10),
        } as any,
        transaction,
      );
      await this.customerRepository.createWithTransaction(
        { user_id: created.id, status: 'active' } as any,
        transaction,
      );
      return created;
    });

    const tokens = await this.sessionService.issue(user.id, client);
    return { ...tokens, user };
  }

  /** A free username from the email's local part (ade.ola, ade.ola2, ...). */
  private async uniqueUsername(email: string): Promise<string> {
    const base =
      email.split('@')[0].toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 30) || 'user';
    for (let i = 0; i < 20; i++) {
      const candidate = i === 0 ? base : `${base}${i + 1}`;
      if (!(await this.userRepository.findOne({ where: { username: candidate } }))) {
        return candidate;
      }
    }
    return `${base}${Date.now().toString(36)}`;
  }
}
