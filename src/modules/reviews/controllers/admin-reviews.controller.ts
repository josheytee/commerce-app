import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { actorOf } from 'src/modules/admin/audit';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import {
  ModerationReasonDto,
  OptionalReasonDto,
  StaffReviewFilterDto,
  StaffReviewQueryDto,
} from '../dto/reviews.dto';
import { ReviewModerationService } from '../review-moderation.service';
import { ReviewQueriesService } from '../review-queries.service';

/** Platform staff: every review, and hide / restore / remove (audited). */
@ApiTags('Admin - Reviews')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin/reviews')
export class AdminReviewsController {
  constructor(
    private readonly queries: ReviewQueriesService,
    private readonly moderation: ReviewModerationService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Reviews across the platform: filter by status, product, business, stars, dates, search',
  })
  list(@Query() q: StaffReviewQueryDto) {
    return this.queries.staffList(q);
  }

  @Get('summary')
  @ApiOperation({
    summary:
      'Published, hidden and removed counts; platform average and stars (published)',
  })
  summary(@Query() q: StaffReviewFilterDto) {
    return this.queries.staffSummary(q);
  }

  @Post('recalculate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Recount every product and business rating from the reviews (repair)',
  })
  recalculate(@Req() req: Request) {
    return this.moderation.recalculate(actorOf(req));
  }

  @Get(':id')
  @ApiOperation({ summary: 'A review with its customer, order and moderation' })
  get(@Param('id', ParseIntPipe) id: number) {
    return this.queries.staffGet(id);
  }

  @Get(':id/history')
  history(@Param('id', ParseIntPipe) id: number) {
    return this.queries.history(id);
  }

  @Post(':id/hide')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Take a published review out of public view (reason required; can be restored)',
  })
  async hide(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ModerationReasonDto,
  ) {
    await this.moderation.moderate(id, 'hide', actorOf(req), body.reason);
    return this.queries.staffGet(id);
  }

  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Publish a hidden review again' })
  async restore(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: OptionalReasonDto,
  ) {
    await this.moderation.moderate(id, 'restore', actorOf(req), body.reason);
    return this.queries.staffGet(id);
  }

  @Post(':id/remove')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Remove a review for good (reason required; kept for the audit trail)',
  })
  async remove(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ModerationReasonDto,
  ) {
    await this.moderation.moderate(id, 'remove', actorOf(req), body.reason);
    return this.queries.staffGet(id);
  }
}
