import { ConflictException, Injectable } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { Sequelize } from 'sequelize-typescript';
import { UserRepository } from 'src/infrastructure/database/repositories';
import { CustomerRepository } from 'src/infrastructure/database/repositories/customer.repository';
import { UserModel } from 'src/infrastructure';
import { ClientInfo, IssuedTokens, SessionService } from './session/session.service';
import { RegisterDto } from './dto/requests';

/** A real bcrypt hash of a random string, compared when the email is unknown. */
const DUMMY_HASH = bcrypt.hashSync(`no-such-user-${Math.random()}`, 10);

@Injectable()
export class AuthService {
  constructor(
    private readonly userRepository: UserRepository,
    private readonly customerRepository: CustomerRepository,
    private readonly sessionService: SessionService,
    private readonly sequelize: Sequelize,
  ) {}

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
