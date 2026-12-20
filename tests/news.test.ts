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
