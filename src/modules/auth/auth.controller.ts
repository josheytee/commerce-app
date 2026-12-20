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
import { ApiAcceptedResponse, ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request as ExpressRequest } from 'express';
import { GetUser } from './decorators/get-user.decorator';
import { AuthService } from './auth.service';
import { LocalAuthGuard } from './local-auth.guard';
import { ForgotPasswordDto, RefreshTokenDto, RegisterDto, ResetPasswordDto, UserLoginDto } from './dto/requests';
import { TokenAuthGuard } from './token-auth.guard';
import { AuthenticatedRequest, AuthenticatedUser } from './interfaces';
import { ClientInfo } from './session/session.service';
import { vendorAccess } from 'src/modules/user/permission/vendor-access';
import { vendorPublicLink } from 'src/modules/public-links/public-status';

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

  @SensitiveRateLimit()
  @Post('password/forgot')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Email a password-reset link' })
  @ApiAcceptedResponse({ description: 'Always the same answer, whether or not the email has an account' })
  async forgotPassword(@Request() req: ExpressRequest, @Body() body: ForgotPasswordDto) {
    await this.authService.forgotPassword(body.email, clientInfo(req));
    return { message: 'If that email has an account, a reset link is on its way.' };
  }

  @SensitiveRateLimit()
  @Post('password/reset')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set a new password with a reset link; signs out every session' })
  async resetPassword(@Request() req: ExpressRequest, @Body() body: ResetPasswordDto) {
    await this.authService.resetPassword(body.token, body.password, clientInfo(req));
    return { password_reset: true };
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
  @ApiOperation({ summary: "The user's businesses, each with `access` (is_owner, role and permissions) and `public_link`" })
  async getVendorProfile(@GetUser() user: AuthenticatedUser) {
    const vendors = user.vendors ?? [];
    const access = await vendorAccess(user.id, vendors);
    // public_link: the shop's storefront address, and why shoppers can't open it yet
    return vendors.map((v) => ({ ...v.toJSON(), access: access.get(v.id), public_link: vendorPublicLink(v) }));
  }

  @ApiBearerAuth()
  @Get('profile/customer')
  @UseGuards(TokenAuthGuard)
  getCustomerProfile(@GetUser() user: AuthenticatedUser) {
    return user.customer;
  }
}
