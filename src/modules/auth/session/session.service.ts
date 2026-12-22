import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { clientVendorScope } from 'src/shared/logging/request-context';
import { InjectModel } from '@nestjs/sequelize';
import { Op } from 'sequelize';
import {
  AddressModel,
  CustomerModel,
  RoleModel,
  SessionModel,
  StoreModel,
  UserModel,
  VendorModel,
} from 'src/infrastructure';
import {
  ACCESS_PREFIX,
  REFRESH_PREFIX,
  accessTtlMs,
  hashToken,
  newToken,
  refreshTtlMs,
} from './session-tokens';

export interface IssuedTokens {
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  /** Seconds until the access token expires. */
  expires_in: number;
  /** Seconds until the refresh token expires. */
  refresh_expires_in: number;
}

export interface ClientInfo {
  userAgent?: string;
  ip?: string;
}

/** last_used_at is written at most this often per session. */
const TOUCH_INTERVAL_MS = 5 * 60_000;

/**
 * Login sessions: the one authentication mechanism.
 *
 * A session has a short-lived access token (sent as `Bearer`) and a
 * long-lived refresh token. Only their SHA-256 hashes are stored. Each
 * refresh rotates both; presenting a refresh token that was already
 * rotated away means it was copied, so the whole session is revoked.
 */
/** The vendor scope of the calling API client (null: platform or no key). */
const requestVendorScope = (): number | null => clientVendorScope() ?? null;

@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  constructor(
    @InjectModel(SessionModel)
    private readonly sessionModel: typeof SessionModel,
  ) {}

  async issue(userId: number, client: ClientInfo = {}): Promise<IssuedTokens> {
    const access = newToken(ACCESS_PREFIX);
    const refresh = newToken(REFRESH_PREFIX);
    const now = Date.now();
    await this.sessionModel.create({
      user_id: userId,
      token: null,
      token_hash: hashToken(access),
      expires_at: new Date(now + accessTtlMs()),
      refresh_token_hash: hashToken(refresh),
      refresh_expires_at: new Date(now + refreshTtlMs()),
      last_used_at: new Date(now),
      user_agent: client.userAgent?.slice(0, 255) ?? null,
      ip: client.ip?.slice(0, 64) ?? null,
      client_vendor_id: requestVendorScope(),
    } as any);
    return this.tokens(access, refresh);
  }

  /** The user behind a live access token, or null. */
  async userForAccessToken(token: string): Promise<UserModel | null> {
    if (!token.startsWith(ACCESS_PREFIX)) return null;
    const session = await this.sessionModel.findOne({
      where: {
        token_hash: hashToken(token),
        revoked_at: null,
        expires_at: { [Op.gt]: new Date() },
      },
      include: [{ model: UserModel, as: 'user', include: USER_INCLUDES }],
    });
    if (!session?.user) return null;
    // A sign-in through a vendor's storefront works only there, and a
    // vendor's storefront can't use sign-ins made elsewhere.
    if ((session.client_vendor_id ?? null) !== requestVendorScope()) return null;

    if (!session.last_used_at || Date.now() - session.last_used_at.getTime() > TOUCH_INTERVAL_MS) {
      await session.update({ last_used_at: new Date() }).catch(() => undefined);
    }
    return session.user;
  }

  /** Exchange a refresh token for a new pair; the old pair stops working. */
  async refresh(refreshToken: string, client: ClientInfo = {}): Promise<IssuedTokens> {
    const invalid = new UnauthorizedException('Invalid or expired refresh token');
    if (typeof refreshToken !== 'string' || !refreshToken.startsWith(REFRESH_PREFIX)) {
      throw invalid;
    }
    const hash = hashToken(refreshToken);

    const session = await this.sessionModel.findOne({ where: { refresh_token_hash: hash } });
    if (!session) {
      const reused = await this.sessionModel.findOne({
        where: { previous_refresh_token_hash: hash },
      });
      if (reused && !reused.revoked_at) {
        this.logger.warn(
          `Refresh token reused for session ${reused.id} (user ${reused.user_id}); revoking it`,
        );
        await reused.update({ revoked_at: new Date() });
      }
      throw invalid;
    }
    if (session.revoked_at || !session.refresh_expires_at || session.refresh_expires_at <= new Date()) {
      throw invalid;
    }
    if ((session.client_vendor_id ?? null) !== requestVendorScope()) throw invalid;

    const access = newToken(ACCESS_PREFIX);
    const refresh = newToken(REFRESH_PREFIX);
    const now = Date.now();
    // Conditional update: two refreshes racing with the same token can't
    // both succeed.
    const [updated] = await this.sessionModel.update(
      {
        token_hash: hashToken(access),
        expires_at: new Date(now + accessTtlMs()),
        previous_refresh_token_hash: hash,
        refresh_token_hash: hashToken(refresh),
        refresh_expires_at: new Date(now + refreshTtlMs()),
        last_used_at: new Date(now),
        ...(client.userAgent ? { user_agent: client.userAgent.slice(0, 255) } : {}),
        ...(client.ip ? { ip: client.ip.slice(0, 64) } : {}),
      } as any,
      { where: { id: session.id, refresh_token_hash: hash, revoked_at: null } },
    );
    if (updated !== 1) throw invalid;
    return this.tokens(access, refresh);
  }

  /** Revoke the session an access token belongs to. */
  async revokeByAccessToken(token: string): Promise<void> {
    await this.sessionModel.update(
      { revoked_at: new Date() },
      { where: { token_hash: hashToken(token), revoked_at: null } },
    );
  }

  /** Revoke every session of a user (log out everywhere). */
  async revokeAllForUser(userId: number): Promise<number> {
    const [count] = await this.sessionModel.update(
      { revoked_at: new Date() },
      { where: { user_id: userId, revoked_at: null } },
    );
    return count;
  }

  /** Delete sessions whose refresh window has passed or that were revoked long ago. */
  async purgeExpired(olderThanDays = 7): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanDays * 86_400_000);
    return this.sessionModel.destroy({
      where: {
        [Op.or]: [
          { refresh_expires_at: { [Op.lt]: new Date() } },
          { revoked_at: { [Op.lt]: cutoff } },
        ],
      },
      force: true,
    });
  }

  private tokens(access: string, refresh: string): IssuedTokens {
    return {
      access_token: access,
      refresh_token: refresh,
      token_type: 'Bearer',
      expires_in: Math.floor(accessTtlMs() / 1000),
      refresh_expires_in: Math.floor(refreshTtlMs() / 1000),
    };
  }
}

/** What req.user carries: the user with their vendors, customer and roles. */
const USER_INCLUDES = [
  {
    model: VendorModel,
    as: 'vendors',
    through: { attributes: [] },
    include: [{ model: StoreModel, as: 'stores' }],
  },
  {
    model: CustomerModel,
    as: 'customer',
    include: [{ model: AddressModel, as: 'default_address' }],
  },
  { model: RoleModel, as: 'roles', through: { attributes: [] } },
];
