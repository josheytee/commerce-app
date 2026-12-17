import { SensitiveRateLimit } from 'src/shared/rate-limit/rate-limit';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Request as ExpressRequest } from 'express';
import { GetUser } from './decorators/get-user.decorator';
import { AuthService } from './auth.service';
import { LocalAuthGuard } from './local-auth.guard';
import { RefreshTokenDto, RegisterDto, UserLoginDto } from './dto/requests';
import { TokenAuthGuard } from './token-auth.guard';
import { AuthenticatedRequest, AuthenticatedUser } from './interfaces';
import { ClientInfo } from './session/session.service';

function clientInfo(req: ExpressRequest): ClientInfo {
  return { userAgent: req.headers['user-agent'], ip: req.ip };
}

function bearer(req: ExpressRequest): string {
  const [scheme, token] = String(req.headers.authorization ?? '').split(' ');
  return scheme === 'Bearer' && token ? token : '';
}

@ApiTags('User Authentication')
@Controller('auth')
export class AuthController {
  constructor(private authService: AuthService) {}

  /**
   * Email and password in; an access token (send as `Bearer`, expires in
   * `expires_in` seconds) and a refresh token out.
   */
  @SensitiveRateLimit()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @UseGuards(LocalAuthGuard)
  async login(@Request() req: AuthenticatedRequest, @Body() _body: UserLoginDto) {
    const tokens = await this.authService.login(req.user as any, clientInfo(req as any));
    return { ...tokens, user: req.user };
  }

  /** Creates a customer account and logs it in. */
  @SensitiveRateLimit()
  @Post('register')
  register(@Request() req: ExpressRequest, @Body() body: RegisterDto) {
    return this.authService.register(body, clientInfo(req));
  }

  /** A new token pair for a refresh token; the old pair stops working. */
  @SensitiveRateLimit()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  refresh(@Request() req: ExpressRequest, @Body() body: RefreshTokenDto) {
    return this.authService.refresh(body.refresh_token, clientInfo(req));
  }

  /** Ends this session. */
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(TokenAuthGuard)
  async logout(@Request() req: ExpressRequest) {
    await this.authService.logout(bearer(req));
    return { logged_out: true };
  }

  /** Ends every session of this user, on all devices. */
  @Post('logout-all')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(TokenAuthGuard)
  async logoutAll(@GetUser() user: AuthenticatedUser) {
    const sessions = await this.authService.logoutEverywhere(user.id);
    return { logged_out: true, sessions };
  }

  @UseGuards(TokenAuthGuard)
  @ApiBearerAuth()
  @Get('profile')
  getProfile(@GetUser() user: AuthenticatedUser) {
    return user;
  }

  @ApiBearerAuth()
  @Get('profile/vendors')
  @UseGuards(TokenAuthGuard)
  getVendorProfile(@GetUser() user: AuthenticatedUser) {
    return user.vendors;
  }

  @ApiBearerAuth()
  @Get('profile/customer')
  @UseGuards(TokenAuthGuard)
  getCustomerProfile(@GetUser() user: AuthenticatedUser) {
    return user.customer;
  }
}
