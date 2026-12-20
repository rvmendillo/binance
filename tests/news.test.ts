import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareNewsToPrices, newsMood, parseRss, parseYahooChart, scoreHeadline } from '../src/engine/news.ts';

const fx = (f: string) => readFileSync(new URL(`./fixtures/news/${f}`, import.meta.url), 'utf8');

describe('news', () => {
  const heads = [...parseRss(fx('yahoo.xml'), 'Yahoo'), ...parseRss(fx('google.xml'), 'Google'), ...parseRss(fx('marketwatch.xml'), 'MW')];
  it('parses feeds', () => {
    expect(heads.length).toBeGreaterThan(50);
    for (const h of heads) expect(h.title.length).toBeGreaterThan(0);
  });
  it('scores words and negation', () => {
    expect(scoreHeadline('Stocks rally to record high')).toBeGreaterThan(0);
    expect(scoreHeadline('Stocks plunge as recession fears grow')).toBeLessThan(0);
    expect(scoreHeadline('Weather report today')).toBe(0);
  });
  it('parses chart and compares', () => {
    const m = parseYahooChart(JSON.parse(fx('gspc.json')), 'S&P 500');
    expect(m).not.toBeNull();
    const latest = Math.max(...heads.map((h) => h.time));
    const r = compareNewsToPrices(newsMood(heads, latest, 3), [m!], 0.02);
    expect(['converging-up', 'converging-down', 'diverging', 'unclear']).toContain(r.verdict);
    const up = compareNewsToPrices({ ...r.mood, score: 0.5, label: 'bullish', scored: 20 }, [{ ...m!, d5: 0.03 }], 0.02);
    expect(up.verdict).toBe('converging-up');
    const div = compareNewsToPrices({ ...r.mood, score: -0.5, label: 'bearish', scored: 20 }, [{ ...m!, d5: 0.03 }], 0.02);
    expect(div.verdict).toBe('diverging');
  });
});

import { combineNews, HORIZONS, movesByHorizon, newsReasons, readHorizons, verdictOf, type Headline } from '../src/engine/news.ts';

const H = 3_600_000;
const hl = (ago: number, title: string, score: number): Headline => ({ title, link: '', source: 't', time: NOW - ago, score });
const NOW = Date.UTC(2026, 11, 20, 12);

describe('news per horizon', () => {
  it('1h mood bullish from 4 recent positive headlines', () => {
    const hs = [0.1, 0.2, 0.3, 0.4].map((a, i) => hl(a * H, `up ${i}`, 0.5));
    const r = readHorizons(hs, NOW, [], {});
    expect(r.find((x) => x.id === '1h')!.mood!.label).toBe('bullish');
    expect(r.find((x) => x.id === '1h')!.mood!.score).toBeGreaterThan(0);
  });
  it('fewer than 3 scored headlines gives no reading and no weight', () => {
    const hs = [hl(0.1 * H, 'a', 0.5), hl(0.2 * H, 'b', 0.5), hl(30 * H, 'c', -0.5), hl(31 * H, 'd', -0.5), hl(32 * H, 'e', -0.5)];
    const r = readHorizons(hs, NOW, [], {});
    expect(r.find((x) => x.id === '1h')!.mood).toBeNull();
    const c = combineNews(r)!;
    // only 3d and 1w have 3+ headlines; both net bearish
    expect(c.horizons).toBe(2);
    expect(c.score).toBeLessThan(0);
  });
  it('no headlines: no combined score; reasons say not counted', () => {
    expect(combineNews(readHorizons([], NOW, [], {}))).toBeNull();
    expect(newsReasons(null)[0]).toMatch(/not counted/);
  });
  it('hourly index fixture gives every horizon', () => {
    const m = parseYahooChart(JSON.parse(fx('gspc-1h.json')), 'S&P 500')!;
    for (const h of HORIZONS) expect(typeof m.moves![h.id]).toBe('number');
  });
  it('moves measured back from the last bar', () => {
    const pts = Array.from({ length: 200 }, (_, i) => ({ time: i * H, close: 100 + i }));
    const mv = movesByHorizon(pts);
    expect(mv['1h']).toBeCloseTo(299 / 298 - 1, 10);
    expect(mv['1w']).toBeCloseTo(299 / (299 - 168) - 1, 10);
    expect(movesByHorizon(pts.slice(0, 10))['1d']).toBeNull();
  });
  it('verdicts: opposite directions diverge; flat is unclear', () => {
    const bear = { score: -0.4, label: 'bearish' as const, count: 5, scored: 5, positive: 0, negative: 5 };
    expect(verdictOf(bear, 0.01, 0.005)).toBe('diverging');
    expect(verdictOf(bear, -0.01, 0.005)).toBe('converging-down');
    expect(verdictOf(bear, 0.001, 0.005)).toBe('unclear');
    expect(verdictOf(null, 0.01, 0.005)).toBe('unclear');
  });
  it('reasons list score, direction and agreeing horizons', () => {
    const hs = Array.from({ length: 6 }, (_, i) => hl(i * 0.1 * H, `x${i}`, -0.6));
    const c = combineNews(readHorizons(hs, NOW, [], {}))!;
    expect(newsReasons(c)[0]).toMatch(/bearish \(-0\.60\): 5 of 5 horizons/);
  });
});
