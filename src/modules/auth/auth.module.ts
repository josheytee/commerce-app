import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LocalStrategy } from './local.strategy';
import { TokenStrategy } from './token.strategy';
import { UserModule } from '../user/user.module';
import { SessionModule } from './session/session.module';
import { CustomerModule } from '../user/customer/customer.module';

/**
 * Authentication: email/password login creates a session; requests carry
 * its opaque access token (TokenAuthGuard). There is no other mechanism.
 */
@Module({
  imports: [
    UserModule,
    SessionModule,
    CustomerModule,
    PassportModule.register({ session: false }),
  ],
  providers: [AuthService, LocalStrategy, TokenStrategy],
  controllers: [AuthController],
})
export class AuthModule {}
