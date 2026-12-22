import { jobReports, resetJobsForTests, runJob, scheduleJob } from './background-jobs';
import { Logger } from '@nestjs/common';

describe('background jobs', () => {
  beforeEach(() => resetJobsForTests());
  beforeAll(() => jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));

  it("a failing run is logged and recorded, never thrown (it used to end the process)", async () => {
    const timer = scheduleJob('sweep', 60_000, async () => undefined);
    clearInterval(timer);
    await expect(runJob('sweep', async () => { throw new Error('db blip'); })).resolves.toBeUndefined();
    const [r] = jobReports();
    expect(r).toMatchObject({ name: 'sweep', failures_in_a_row: 1, last_error: 'db blip', last_succeeded_at: null });

    await runJob('sweep', async () => 'ok');
    expect(jobReports()[0]).toMatchObject({ failures_in_a_row: 0, stale: false });
    expect(jobReports()[0].last_succeeded_at).not.toBeNull();
  });

  it('is stale after three intervals without a success', async () => {
    clearInterval(scheduleJob('reminders', 1_000, async () => undefined));
    expect(jobReports(Date.now() + 2_000)[0].stale).toBe(false);
    expect(jobReports(Date.now() + 4_000)[0].stale).toBe(true);
    await runJob('reminders', async () => undefined);
    expect(jobReports(Date.now() + 2_000)[0].stale).toBe(false);
  });

  it('keeps running on its interval after a failure', async () => {
    jest.useFakeTimers();
    try {
      let calls = 0;
      const timer = scheduleJob('flaky', 1_000, async () => {
        calls++;
        if (calls === 1) throw new Error('first run fails');
      });
      await jest.advanceTimersByTimeAsync(3_000);
      clearInterval(timer);
      expect(calls).toBe(3);
      expect(jobReports()[0].failures_in_a_row).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
