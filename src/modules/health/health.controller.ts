import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Sequelize } from 'sequelize-typescript';
import { Public } from 'src/modules/auth/decorators/public.decorator';
import { NoRateLimit } from 'src/shared/rate-limit/rate-limit';
import { jobReports } from 'src/shared/background-jobs';

/**
 * For the host's health check (render.yaml healthCheckPath) and uptime
 * monitors. Public, so it says nothing sensitive: database reachable or
 * not, and whether each background job has run lately (errors go to the
 * logs, not here). 503 when the database is unreachable.
 */
@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly sequelize: Sequelize) {}

  @Get()
  @Public()
  @NoRateLimit()
  async check() {
    try {
      await this.sequelize.query('SELECT 1', { logging: false });
    } catch {
      throw new ServiceUnavailableException('Database unreachable');
    }
    const jobs = jobReports().map(({ name, stale, last_succeeded_at }) => ({ name, stale, last_succeeded_at }));
    return {
      status: jobs.some((j) => j.stale) ? 'degraded' : 'ok',
      database: 'ok',
      uptime_seconds: Math.round(process.uptime()),
      version: process.env.RENDER_GIT_COMMIT?.slice(0, 12) ?? null,
      jobs,
    };
  }
}
