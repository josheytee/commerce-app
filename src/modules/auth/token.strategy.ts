import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-strategy';
import { Request } from 'express';
import { AuthService } from './auth.service';

/**
 * `Authorization: Bearer <access token>` → the session's user on req.user.
 * Fails (401) for a missing, unknown, expired or revoked token.
 */
export class SessionTokenStrategy extends Strategy {
  name = 'token';

  constructor(private readonly authService: AuthService) {
    super();
  }

  async authenticate(req: Request): Promise<void> {
    const self = this as any;
    const [scheme, token] = String(req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) {
      return self.fail('Authorization token not found', 401);
    }
    try {
      const user = await this.authService.validateToken(token);
      return user ? self.success(user) : self.fail('Invalid or expired token', 401);
    } catch (error) {
      return self.error(error);
    }
  }
}

@Injectable()
export class TokenStrategy extends PassportStrategy(SessionTokenStrategy, 'token') {
  constructor(authService: AuthService) {
    super(authService);
  }
}
