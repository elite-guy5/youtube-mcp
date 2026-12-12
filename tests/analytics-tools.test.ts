import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { AuthManager } from '../src/auth/auth-manager.js';
import { allTools } from '../src/tool-configs.js';
import { analyzeDayOfWeekPatterns } from '../src/utils/formatters/discovery.js';
import { generateAudienceInsights } from '../src/utils/formatters/audience.js';

const RANGE = { startDate: '2026-11-01', endDate: '2026-11-30' };

/** Runs a tool's handler with a YouTubeClient stub that returns the given rows. */
async function runTool(name: string, clientMethod: string, rows: any[][] | undefined, params: object = {}) {
  const tool = allTools.find(t => t.name === name)!;
  const client = { [clientMethod]: async () => ({ columnHeaders: [], rows }) };
  const result = await tool.handler({ ...RANGE, ...params } as any, { getYouTubeClient: async () => client } as any);
  assert.ok(!result.isError, result.content[0].text);
  return result.content[0].text as string;
}

test('demographics reads age group, gender, and percentage from separate columns', async () => {
  const text = await runTool('get_video_demographics', 'getDemographics', [
    ['age25-34', 'female', 4.2],
    ['age25-34', 'male', 20.5],
    ['age35-44', 'user_specified', 1]
  ]);

  assert.match(text, /Ages 25-34:\n  👤 Female: 4\.2%\n  👤 Male: 20\.5%\n/);
  assert.match(text, /Ages 35-44:\n  👤 User specified: 1\.0%\n/);
  assert.doesNotMatch(text, /NaN|%%|Unknown/);
});

test('geographic distribution prints one percent sign, including the "other countries" line', async () => {
  const rows = Array.from({ length: 11 }, (_, i) => [`C${i}`, i === 10 ? 50 : 95, 1, 1]);
  const text = await runTool('get_geographic_distribution', 'getGeographicDistribution', rows);

  assert.match(text, /C0: 95 views \(9\.5%\)/);
  assert.match(text, /1 other countries \(50 views, 5\.0%\)/);
  assert.doesNotMatch(text, /%%/);
});

test('audience insights print one percent sign', () => {
  const geo = ['US', 'CA', 'GB', 'AU', 'DE'].map((country, i) => ({
    country, views: i === 0 ? 60 : 10, estimatedMinutesWatched: 0, averageViewDuration: 0
  }));
  const insights = generateAudienceInsights(geo, []);

  assert.equal(insights.length, 2);
  assert.doesNotMatch(insights.join('\n'), /%%/);
});

test('weekday does not depend on the local time zone', () => {
  const original = process.env.TZ;
  try {
    for (const zone of ['America/New_York', 'UTC', 'Asia/Tokyo']) {
      process.env.TZ = zone;
      const days = analyzeDayOfWeekPatterns({ columnHeaders: [], rows: [['2026-11-22', 100, 10, 1]] });
      assert.equal(days[0].dayOfWeek, 'Sunday', zone);
    }
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

for (const name of ['get_audience_retention', 'get_retention_dropoff_points']) {
  for (const rows of [[], undefined]) {
    test(`${name} reports missing data instead of a rating (rows: ${JSON.stringify(rows)})`, async () => {
      const text = await runTool(name, 'getAudienceRetention', rows, { videoId: 'abc', threshold: 0.1 });

      assert.match(text, /No retention data available/);
      assert.doesNotMatch(text, /0\.0%|Poor|No significant/);
    });
  }
}

test('retention tools still analyze real data', async () => {
  const rows = [[0.01, 0.9, 0.5], [0.02, 0.5, 0.5], [1, 0.45, 0.5]];
  const params = { videoId: 'abc', threshold: 0.1 };

  assert.match(await runTool('get_audience_retention', 'getAudienceRetention', rows, params), /Start Retention: 90\.0%/);
  assert.match(await runTool('get_retention_dropoff_points', 'getAudienceRetention', rows, params), /Audience Loss: 40\.0%/);
  assert.match(
    await runTool('get_retention_dropoff_points', 'getAudienceRetention', [[0.5, 0.5, 0.5], [1, 0.45, 0.5]], params),
    /No significant retention drop-off points/
  );
});

test('a failed token refresh logs the reason without credentials', async () => {
  const log = mock.method(console, 'error', () => {});
  try {
    const error = Object.assign(new Error('invalid_grant'), {
      config: { data: { refresh_token: 'SECRET-REFRESH-TOKEN' } }
    });
    const auth = {
      credentials: { refresh_token: 'SECRET-REFRESH-TOKEN', expiry_date: 1 },
      refreshAccessToken: async () => { throw error; }
    };

    // Called directly: getAuthClient would fall back to the browser sign-in flow.
    await assert.rejects((new AuthManager() as any).refreshTokenIfNeeded(auth));

    const { inspect } = await import('node:util');
    const output = log.mock.calls.map(call => call.arguments.map(a => inspect(a, { depth: null })).join(' ')).join('\n');
    assert.match(output, /invalid_grant/);
    assert.doesNotMatch(output, /SECRET/);
  } finally {
    log.mock.restore();
  }
});

test('server info lists only implemented capabilities', async () => {
  const tool = allTools.find(t => t.name === 'get_server_info')!;
  const result = await tool.handler({ format: 'json' } as any, {} as any);

  assert.deepEqual(JSON.parse(result.content[0].text).capabilities, ['tools', 'prompts']);
});
