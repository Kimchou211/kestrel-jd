import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createManualVerifiedEconomicEvent,
  FEDERAL_RESERVE_RSS,
  parseBeaReleaseSchedule,
  parseFedFomcCalendar,
  isWithinPreEventWindow,
  parseOfficialRss,
} from '../src/server/newsSources.ts';

test('creates manual verified PPI events only from an official future BLS release URL', () => {
  const now = new Date('2026-12-15T10:00:00.000Z');
  const event = createManualVerifiedEconomicEvent({
    title: 'Core PPI',
    scheduledAt: '2026-12-16T13:30:00.000Z',
    sourceUrl: 'https://www.bls.gov/schedule/news_release/ppi.htm',
  }, now);

  assert.equal(event.id, 'manual-bls-core-ppi-2026-12-16');
  assert.equal(event.timeZone, 'America/New_York');
  assert.equal(event.impact, 'high');
  assert.deepEqual(event.tags, ['Inflation', 'Macro']);
  assert.equal(event.forecast, null);
});

test('rejects unverified domains and invalid or expired manual event times', () => {
  const now = new Date('2026-12-15T10:00:00.000Z');
  const validTime = '2026-12-16T13:30:00.000Z';
  assert.throws(() => createManualVerifiedEconomicEvent({
    title: 'Core PPI',
    scheduledAt: validTime,
    sourceUrl: 'https://example.com/ppi',
  }, now), /must link to bls\.gov/);
  assert.throws(() => createManualVerifiedEconomicEvent({
    title: 'Core PPI',
    scheduledAt: '2026-02-31T13:30:00.000Z',
    sourceUrl: 'https://www.bls.gov/schedule/news_release/ppi.htm',
  }, now), /valid event time/);
  assert.throws(() => createManualVerifiedEconomicEvent({
    title: 'Core PPI',
    scheduledAt: '2026-12-14T13:30:00.000Z',
    sourceUrl: 'https://www.bls.gov/schedule/news_release/ppi.htm',
  }, now), /must be in the future/);
});

test('parses relevant official RSS items and rejects links outside the source domain', () => {
  const xml = `
    <rss><channel>
      <item>
        <title><![CDATA[Federal Reserve issues FOMC statement &amp; outlook]]></title>
        <link><![CDATA[https://www.federalreserve.gov/newsevents/pressreleases/monetary.htm]]></link>
        <guid><![CDATA[monetary-1]]></guid>
        <description><![CDATA[The Federal Reserve announced its rate decision.]]></description>
        <pubDate>Wed, 9 Dec 2026 19:00:00 GMT</pubDate>
      </item>
      <item>
        <title>Unrelated enforcement notice</title>
        <link>https://www.federalreserve.gov/news/unrelated.htm</link>
        <pubDate>Wed, 9 Dec 2026 19:00:00 GMT</pubDate>
      </item>
      <item>
        <title>FOMC rate decision</title>
        <link>https://example.com/fake.xml</link>
        <pubDate>Wed, 9 Dec 2026 19:00:00 GMT</pubDate>
      </item>
    </channel></rss>
  `;

  const items = parseOfficialRss(xml, FEDERAL_RESERVE_RSS);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Federal Reserve issues FOMC statement & outlook');
  assert.equal(items[0].impact, 'high');
  assert.ok(items[0].tags.includes('Fed'));
  assert.equal(items[0].externalId, 'monetary-1');
});

test('parses future BEA GDP and PCE dates without inventing consensus values', () => {
  const json = JSON.stringify({
    'Gross Domestic Product': {
      release_dates: ['2027-01-28T13:30:00+00:00', '2027-01-28T13:30:00+00:00'],
    },
    'Personal Income and Outlays': {
      release_dates: ['2027-01-29T13:30:00+00:00'],
    },
    'U.S. International Trade in Goods and Services': {
      release_dates: ['2027-02-04T13:30:00+00:00'],
    },
  });

  const events = parseBeaReleaseSchedule(json, Date.parse('2027-01-01T00:00:00Z'));
  assert.equal(events.length, 2);
  assert.equal(events[0].scheduledAt, '2027-01-28T13:30:00.000Z');
  assert.equal(events[0].forecast, null);
  assert.equal(events[0].previous, null);
  assert.equal(events[0].actual, null);
  assert.equal(events[1].title, 'Personal Income and Outlays (PCE inflation)');
});

test('parses FOMC statement dates with Eastern standard and daylight time offsets', () => {
  const html = `
    <div class="panel">
      <div class="panel-heading"><h4><a id="2027">2027 FOMC Meetings</a></h4></div>
      <div class="row fomc-meeting">
        <div class="fomc-meeting__month"><strong>January</strong></div>
        <div class="fomc-meeting__date">26-27</div>
      </div>
      <div class="row fomc-meeting">
        <div class="fomc-meeting__month"><strong>March</strong></div>
        <div class="fomc-meeting__date">16-17*</div>
      </div>
    </div>
  `;

  const events = parseFedFomcCalendar(html, Date.parse('2026-12-01T00:00:00Z'));
  assert.equal(events.length, 2);
  assert.equal(events[0].scheduledAt, '2027-01-27T19:00:00.000Z');
  assert.equal(events[1].scheduledAt, '2027-03-17T18:00:00.000Z');
  assert.equal(events[0].timeBasis, 'standard_release_time');
});

test('limits automated analysis to the defined pre-event window', () => {
  const eventTime = Date.parse('2027-01-27T19:00:00.000Z');
  const scheduledAt = new Date(eventTime);
  assert.equal(isWithinPreEventWindow(scheduledAt, eventTime - 10 * 60_000), true);
  assert.equal(isWithinPreEventWindow(scheduledAt, eventTime - 8 * 60_000), true);
  assert.equal(isWithinPreEventWindow(scheduledAt, eventTime - 7 * 60_000), false);
  assert.equal(isWithinPreEventWindow(scheduledAt, eventTime - 11 * 60_000), false);
});
