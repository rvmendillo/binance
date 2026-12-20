/**
 * Global market news vs actual price movement.
 *
 * Headlines from several finance feeds are scored with a market-specific word list
 * (rally, surge, record high = positive; selloff, plunge, recession = negative, with
 * simple negation handling). The average mood over recent days is compared with what
 * prices actually did: world stock indexes (US, Europe, Asia) and ETH. When both point
 * the same way the news "converges" with prices; otherwise it diverges (often a sign
 * the move is not yet priced in, or that the headlines are noise).
 * Informational only: it never trades.
 */

export interface Headline {
  title: string;
  source: string;
  time: number;
  link: string;
  score: number;
}

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/<[^>]+>/g, '')
    .trim();

const tag = (item: string, name: string) => {
  const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(item);
  return m ? decode(m[1]) : '';
};

/** Parse an RSS 2.0 feed into headlines (no DOM needed, works in workers and Node). */
export function parseRss(xml: string, source: string): Headline[] {
  const items = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? [];
  const out: Headline[] = [];
  for (const it of items) {
    let title = tag(it, 'title');
    // Google News appends " - Publisher"
    const src = tag(it, 'source') || source;
    if (src && title.endsWith(` - ${src}`)) title = title.slice(0, -(src.length + 3));
    const time = Date.parse(tag(it, 'pubDate'));
    if (!title || !Number.isFinite(time)) continue;
    out.push({ title, source: src, time, link: tag(it, 'link'), score: scoreHeadline(title) });
  }
  return out;
}

// market-specific lexicon; weights reflect strength
const POS: Record<string, number> = {
  rally: 2, rallies: 2, rallied: 2, surge: 2, surges: 2, surged: 2, soar: 2, soars: 2, soared: 2, jump: 1.5, jumps: 1.5, jumped: 1.5,
  gain: 1, gains: 1, gained: 1, rise: 1, rises: 1, rose: 1, climb: 1, climbs: 1, climbed: 1, rebound: 1.5, rebounds: 1.5, rebounded: 1.5,
  record: 1.5, high: 0.5, highs: 1, bull: 1.5, bullish: 2, upgrade: 1, upgrades: 1, beat: 1, beats: 1, optimism: 1.5, optimistic: 1.5,
  boost: 1, boosts: 1, recovery: 1, recovers: 1, strong: 0.5, strength: 0.5, growth: 0.5, cut: 0.5, cuts: 0.5, easing: 1, buy: 0.5,
  outperform: 1, upbeat: 1.5, up: 0.5, best: 1, higher: 1, advance: 1, advances: 1, green: 0.5, inflows: 1,
};
const NEG: Record<string, number> = {
  selloff: 2, 'sell-off': 2, plunge: 2.5, plunges: 2.5, plunged: 2.5, crash: 2.5, crashes: 2.5, tumble: 2, tumbles: 2, tumbled: 2,
  slump: 2, slumps: 2, slumped: 2, fall: 1, falls: 1, fell: 1, drop: 1, drops: 1, dropped: 1, decline: 1, declines: 1, declined: 1,
  slide: 1, slides: 1, sink: 1.5, sinks: 1.5, sank: 1.5, loss: 1, losses: 1, lower: 1, bear: 1.5, bearish: 2, recession: 2, fears: 1.5,
  fear: 1.5, worry: 1, worries: 1, concerns: 1, downgrade: 1, downgrades: 1, miss: 1, misses: 1, weak: 1, weakness: 1, turmoil: 2,
  panic: 2, volatility: 0.5, inflation: 0.5, hike: 1, hikes: 1, tariff: 1, tariffs: 1, war: 1.5, default: 1.5, outflows: 1, slowdown: 1.5,
  worst: 1.5, down: 1, warning: 1, warns: 1, red: 0.5, correction: 1.5, rout: 2, beaten: 1, 'beaten-down': 1, crisis: 2, risk: 0.5, layoffs: 1,
};
const NEGATORS = new Set(['no', 'not', 'never', "isn't", "aren't", "won't", "didn't", 'without', 'fails', 'failed']);

/** Headline mood in [-1, 1]. Positive = good for prices. */
export function scoreHeadline(title: string): number {
  const words = title.toLowerCase().replace(/[’]/g, "'").split(/[^a-z'-]+/).filter(Boolean);
  let s = 0;
  let hits = 0;
  words.forEach((w, i) => {
    const v = (POS[w] ?? 0) - (NEG[w] ?? 0);
    if (!v) return;
    const negated = NEGATORS.has(words[i - 1] ?? '') || NEGATORS.has(words[i - 2] ?? '');
    s += negated ? -v : v;
    hits++;
  });
  if (!hits) return 0;
  return Math.max(-1, Math.min(1, s / 3));
}

export interface Mood {
  /** Average of non-neutral headline scores in [-1, 1]. */
  score: number;
  count: number;
  scored: number;
  positive: number;
  negative: number;
  label: 'bullish' | 'bearish' | 'mixed';
}

/** Mood of headlines within the last `days`, duplicates removed. */
export function newsMood(headlines: Headline[], now: number, days = 3): Mood {
  const seen = new Set<string>();
  const recent = headlines.filter((h) => {
    const k = h.title.toLowerCase().slice(0, 80);
    if (seen.has(k) || now - h.time > days * 86_400_000 || h.time > now + 3_600_000) return false;
    seen.add(k);
    return true;
  });
  const scored = recent.filter((h) => h.score !== 0);
  const score = scored.length ? scored.reduce((a, h) => a + h.score, 0) / scored.length : 0;
  const positive = scored.filter((h) => h.score > 0).length;
  const negative = scored.filter((h) => h.score < 0).length;
  return { score, count: recent.length, scored: scored.length, positive, negative, label: score > 0.1 ? 'bullish' : score < -0.1 ? 'bearish' : 'mixed' };
}

export interface MarketMove {
  symbol: string;
  name: string;
  last: number;
  /** Change over the last day and the last 5 trading days. */
  d1: number;
  d5: number;
  /** Move over each horizon (hourly data). */
  moves?: Record<HorizonId, number | null>;
}

/** Parse Yahoo's chart API response. Hourly closes give every horizon; daily closes give 1d and longer. */
export function parseYahooChart(json: unknown, name: string): MarketMove | null {
  const r = (json as { chart?: { result?: { meta?: { symbol?: string }; timestamp?: number[]; indicators?: { quote?: { close?: (number | null)[] }[] } }[] } })?.chart?.result?.[0];
  const ts = r?.timestamp ?? [];
  const raw = r?.indicators?.quote?.[0]?.close ?? [];
  const points: PricePoint[] = [];
  raw.forEach((c, i) => {
    if (typeof c === 'number' && c > 0 && Number.isFinite(ts[i])) points.push({ time: ts[i] * 1000, close: c });
  });
  if (points.length < 6) return null;
  const last = points[points.length - 1].close;
  const moves = movesByHorizon(points);
  return {
    symbol: r?.meta?.symbol ?? name,
    name,
    last,
    d1: moves['1d'] ?? last / points[points.length - 2].close - 1,
    d5: moves['1w'] ?? last / points[points.length - 6].close - 1,
    moves,
  };
}

// ---------------------------------------------------------------------------
// Horizons: the same idea as the timeframes of the price analysis.

export type HorizonId = '1h' | '4h' | '1d' | '3d' | '1w';
export const HORIZONS: { id: HorizonId; ms: number; weight: number }[] = [
  { id: '1h', ms: 3_600_000, weight: 1 },
  { id: '4h', ms: 4 * 3_600_000, weight: 2 },
  { id: '1d', ms: 86_400_000, weight: 3 },
  { id: '3d', ms: 3 * 86_400_000, weight: 4 },
  { id: '1w', ms: 7 * 86_400_000, weight: 5 },
];
/** A horizon needs this many scored headlines to have a reading. */
export const MIN_SCORED = 3;
/** Mood above +0.1 is bullish, below -0.1 bearish. */
export const MOOD_BAND = 0.1;

export interface PricePoint {
  time: number;
  close: number;
}

/**
 * Price move over each horizon, measured back from the last bar (markets close at night
 * and on weekends, so "the last hour" is the last trading hour). Null when the data does
 * not reach back that far.
 */
export function movesByHorizon(points: PricePoint[]): Record<HorizonId, number | null> {
  const out = {} as Record<HorizonId, number | null>;
  const last = points[points.length - 1];
  for (const h of HORIZONS) {
    let ref: PricePoint | undefined;
    for (let i = points.length - 2; i >= 0; i--) {
      if (points[i].time <= last.time - h.ms) {
        ref = points[i];
        break;
      }
    }
    out[h.id] = last && ref ? last.close / ref.close - 1 : null;
  }
  return out;
}

export interface HorizonReading {
  id: HorizonId;
  weight: number;
  /** Null when fewer than MIN_SCORED headlines are scored in this horizon. */
  mood: Mood | null;
  /** Average move of the world indexes that have data for this horizon. */
  stocks: number | null;
  eth: number | null;
  verdict: NewsVsPrice['verdict'];
}

/** Flat band: smaller moves count as no direction (short horizons move less). */
export const flatBand = (id: HorizonId) => (id === '1h' || id === '4h' ? 0.002 : 0.005);

export function verdictOf(mood: Mood | null, move: number | null, band: number): NewsVsPrice['verdict'] {
  if (!mood || move === null) return 'unclear';
  const n = mood.label === 'bullish' ? 1 : mood.label === 'bearish' ? -1 : 0;
  const p = Math.abs(move) < band ? 0 : Math.sign(move);
  if (n === 0 || p === 0) return 'unclear';
  if (n === p) return n > 0 ? 'converging-up' : 'converging-down';
  return 'diverging';
}

/** News mood, stock and ETH moves, and a verdict for every horizon. */
export function readHorizons(headlines: Headline[], now: number, moves: MarketMove[], eth: Partial<Record<HorizonId, number | null>>): HorizonReading[] {
  return HORIZONS.map((h) => {
    const m = newsMood(headlines, now, h.ms / 86_400_000);
    const mood = m.scored >= MIN_SCORED ? m : null;
    const have = moves.map((x) => x.moves?.[h.id]).filter((v): v is number => typeof v === 'number');
    const stocks = have.length ? have.reduce((a, v) => a + v, 0) / have.length : null;
    return { id: h.id, weight: h.weight, mood, stocks, eth: eth[h.id] ?? null, verdict: verdictOf(mood, stocks, flatBand(h.id)) };
  });
}

export interface NewsScore {
  /** Weighted mean mood over horizons with a reading, in [-1, 1]. */
  score: number;
  label: Mood['label'];
  /** Horizons with a reading, and how many of them lean the same way as the score. */
  horizons: number;
  agree: number;
  /** Horizons where news and stock prices converge. */
  converging: number;
}

/** One news number for the synthesis; null when no horizon has a reading. */
export function combineNews(readings: HorizonReading[]): NewsScore | null {
  const live = readings.filter((r) => r.mood);
  if (!live.length) return null;
  const w = live.reduce((a, r) => a + r.weight, 0);
  const score = live.reduce((a, r) => a + r.weight * r.mood!.score, 0) / w;
  const label: Mood['label'] = score > MOOD_BAND ? 'bullish' : score < -MOOD_BAND ? 'bearish' : 'mixed';
  const dir = Math.sign(score);
  return {
    score,
    label,
    horizons: live.length,
    agree: live.filter((r) => dir !== 0 && Math.sign(r.mood!.score) === dir && Math.abs(r.mood!.score) > MOOD_BAND).length,
    converging: readings.filter((r) => r.verdict === 'converging-up' || r.verdict === 'converging-down').length,
  };
}

/** Plain-language lines for the decision reasons. */
export function newsReasons(n: NewsScore | null): string[] {
  if (!n) return ['World news: not counted (no news loaded).'];
  return [
    `World news is ${n.label} (${n.score >= 0 ? '+' : ''}${n.score.toFixed(2)}): ${n.agree} of ${n.horizons} horizons lean that way; news and stocks converge on ${n.converging}.`,
  ];
}

export interface NewsVsPrice {
  mood: Mood;
  /** Average 5-day move of the world indexes. */
  stocks5d: number;
  eth5d: number | null;
  verdict: 'converging-up' | 'converging-down' | 'diverging' | 'unclear';
  text: string;
}

/** Do the headlines agree with what prices did? */
export function compareNewsToPrices(mood: Mood, moves: MarketMove[], eth5d: number | null): NewsVsPrice {
  const stocks5d = moves.length ? moves.reduce((a, m) => a + m.d5, 0) / moves.length : 0;
  const priceDir = Math.abs(stocks5d) < 0.005 ? 0 : Math.sign(stocks5d);
  const newsDir = mood.label === 'bullish' ? 1 : mood.label === 'bearish' ? -1 : 0;
  let verdict: NewsVsPrice['verdict'];
  let text: string;
  if (!moves.length || mood.scored < 5) {
    verdict = 'unclear';
    text = 'Not enough headlines or price data to compare.';
  } else if (newsDir !== 0 && newsDir === priceDir) {
    verdict = newsDir > 0 ? 'converging-up' : 'converging-down';
    text = `News and prices agree: headlines are ${mood.label} and world stocks moved ${(stocks5d * 100).toFixed(1)}% in a week.`;
  } else if (newsDir === 0 || priceDir === 0) {
    verdict = 'unclear';
    text = `No clear direction: headlines are ${mood.label}, world stocks moved ${(stocks5d * 100).toFixed(1)}% in a week.`;
  } else {
    verdict = 'diverging';
    text = `News and prices disagree: headlines are ${mood.label} but world stocks moved ${(stocks5d * 100).toFixed(1)}% in a week.`;
  }
  if (eth5d !== null && priceDir !== 0) {
    text += Math.sign(eth5d) === priceDir ? ` ETH moved with stocks (${(eth5d * 100).toFixed(1)}%).` : ` ETH went the other way (${(eth5d * 100).toFixed(1)}%).`;
  }
  return { mood, stocks5d, eth5d, verdict, text };
}

/** Feeds and indexes used. The iPhone app's native layer fetches only these hosts. */
export const NEWS_FEEDS = [
  { source: 'Yahoo Finance', url: 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=%5EGSPC,%5EDJI,%5EIXIC,%5EFTSE,%5EN225&region=US&lang=en-US' },
  { source: 'MarketWatch', url: 'https://feeds.content.dowjones.io/public/rss/mw_topstories' },
  { source: 'Google News', url: 'https://news.google.com/rss/search?q=global+stock+market+when:7d&hl=en-US&gl=US&ceid=US:en' },
];
export const WORLD_INDEXES = [
  { symbol: '^GSPC', name: 'S&P 500' },
  { symbol: '^IXIC', name: 'Nasdaq' },
  { symbol: '^STOXX50E', name: 'Euro Stoxx 50' },
  { symbol: '^FTSE', name: 'FTSE 100' },
  { symbol: '^N225', name: 'Nikkei 225' },
  { symbol: '^HSI', name: 'Hang Seng' },
  { symbol: 'PSEI.PS', name: 'PSEi' },
];
export const chartUrl = (symbol: string) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1mo&interval=1h`;
