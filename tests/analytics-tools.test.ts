import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { AuthManager } from '../src/auth/auth-manager.js';
import { allTools } from '../src/tool-configs.js';
import { analyzeDayOfWeekPatterns } from '../src/utils/formatters/discovery.js';
import { generateAudienceInsights } from '../src/utils/formatters/audience.js';
import { findCriticalMoments } from '../src/utils/formatters/performance.js';

const RANGE = { startDate: '2026-11-01', endDate: '2026-11-30' };

/** Runs a tool's handler with a YouTubeClient stub that returns the given rows. */
async function runTool(name: string, clientMethod: string, rows: any[][] | undefined, params: object = {}, clientExtras: object = {}) {
  const tool = allTools.find(t => t.name === name)!;
  const client = { [clientMethod]: async () => ({ columnHeaders: [], rows }), ...clientExtras };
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

test('posting analysis summarizes the channel\'s own weekdays instead of fixed advice', async () => {
  const text = await runTool('get_optimal_posting_time', 'getOptimalPostingTime', [
    ['2026-11-22', 300, 30, 3], // Sunday
    ['2026-11-23', 100, 10, 1], // Monday
    ['2026-11-24', 200, 20, 2]  // Tuesday
  ]);

  assert.match(text, /Highest average views: Sunday \(300\)/);
  assert.match(text, /Lowest average views: Monday \(100\)/);
  assert.match(text, /not when videos were published/);
  assert.match(text, /no hour-of-day data/);
  assert.match(text, /Small sample/);
  assert.doesNotMatch(text, /\d:00|highest engagement|algorithm boost/);
});

test('posting analysis needs two weekdays to rank, and drops the sample warning with enough data', async () => {
  const oneDay = await runTool('get_optimal_posting_time', 'getOptimalPostingTime', [['2026-11-22', 300, 30, 3]]);
  assert.doesNotMatch(oneDay, /Highest average views|Lowest average views/);

  const fourWeeks = Array.from({ length: 28 }, (_, i) => [`2026-11-${String(i + 1).padStart(2, '0')}`, 100 + i, 10, 1]);
  const text = await runTool('get_optimal_posting_time', 'getOptimalPostingTime', fourWeeks);
  assert.doesNotMatch(text, /Small sample/);
});

test('retention moments are labeled as a share of the video, not seconds', () => {
  const point = (timePercent: number, retentionPercent: number) => ({ timePercent, retentionPercent });

  assert.deepEqual(findCriticalMoments([point(1, 90), point(15, 30)]), [{
    type: 'hook_problem',
    description: 'Retention falls 60 points or more in the first 15% of the video',
    timeRange: '0-15% of video'
  }]);
  assert.deepEqual(findCriticalMoments([point(30, 90), point(60, 40)]), [{
    type: 'expectation_mismatch',
    description: 'Retention falls 15 points or more between 30% and 60% of the video',
    timeRange: '30-60% of video'
  }]);
});

test('mid-video check uses the total drop from 30% to 60%, at YouTube\'s 1% steps', () => {
  // Loses `drop` points evenly between 30% and 60%, and is flat elsewhere
  const curve = (drop: number) => Array.from({ length: 100 }, (_, i) => {
    const timePercent = i + 1;
    const progress = Math.min(Math.max((timePercent - 30) / 30, 0), 1);
    return { timePercent, retentionPercent: 60 - drop * progress };
  });
  const types = (drop: number) => findCriticalMoments(curve(drop)).map(moment => moment.type);

  assert.deepEqual(types(20), ['expectation_mismatch']);
  assert.deepEqual(types(15), ['expectation_mismatch']);
  assert.deepEqual(types(14), []);
  assert.deepEqual(types(-20), [], 'rising retention is not a drop');
  assert.deepEqual(findCriticalMoments([{ timePercent: 45, retentionPercent: 50 }]), [], 'one point has no drop');
});

test('early-drop check ignores the drop that is normal for long videos', () => {
  const types = (first: number, at15: number) => findCriticalMoments([
    { timePercent: 1, retentionPercent: first },
    { timePercent: 15, retentionPercent: at15 }
  ]).map(moment => moment.type);

  assert.deepEqual(types(90, 40), []);
  assert.deepEqual(types(90, 31), []);
  assert.deepEqual(types(90, 30), ['hook_problem']);
});

test('retention is rated against videos of similar length, not a fixed percentage', async () => {
  const rate = (relative: number | null) => runTool('get_audience_retention', 'getAudienceRetention',
    [[0.01, 0.9, relative], [1, 0.1, relative]], { videoId: 'abc' });

  assert.match(await rate(0.6), /Above typical/);
  assert.match(await rate(0.5), /Typical for its length/);
  assert.match(await rate(0.4), /Typical for its length/);
  assert.match(await rate(0.39), /Below typical/);
  assert.match(await rate(0.35), /0\.35 \(0\.5 is the midpoint\)/);
  assert.doesNotMatch(await rate(0.5), /urgent|Below 25%/);

  const missing = await rate(null);
  assert.match(missing, /comparison unavailable/);
  assert.doesNotMatch(missing, /typical/i);
});

test('videos of 3 minutes or less use a lower early-drop threshold', async () => {
  const run = (drop: number, details: () => Promise<any>) => runTool('get_audience_retention', 'getAudienceRetention',
    [[0.01, 1.2, 0.5], [0.15, 1.2 - drop / 100, 0.5]], { videoId: 'abc' }, { getVideoDetails: details });
  const lasting = (duration: string) => async () => ({ contentDetails: { duration } });

  assert.match(await run(40, lasting('PT44S')), /falls 35 points or more in the first 15%/);
  assert.doesNotMatch(await run(30, lasting('PT44S')), /in the first 15%/);
  assert.doesNotMatch(await run(40, lasting('PT1H')), /in the first 15%/);
  assert.match(await run(65, lasting('PT1H')), /falls 60 points or more in the first 15%/);

  // Deleted videos still have analytics, so a failed lookup must not fail the tool
  const failing = async () => { throw new Error('Video not found'); };
  assert.doesNotMatch(await run(40, failing), /in the first 15%/);
  assert.match(await run(65, failing), /falls 60 points or more in the first 15%/);
});
