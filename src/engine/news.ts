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
}

/** Parse Yahoo's chart API response (daily closes). */
export function parseYahooChart(json: unknown, name: string): MarketMove | null {
  const r = (json as { chart?: { result?: { meta?: { symbol?: string }; indicators?: { quote?: { close?: (number | null)[] }[] } }[] } })?.chart?.result?.[0];
  const closes = (r?.indicators?.quote?.[0]?.close ?? []).filter((x): x is number => typeof x === 'number' && x > 0);
  if (closes.length < 6) return null;
  const last = closes[closes.length - 1];
  return { symbol: r?.meta?.symbol ?? name, name, last, d1: last / closes[closes.length - 2] - 1, d5: last / closes[closes.length - 6] - 1 };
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
    text = `News and prices agree: headlines are ${mood.label} and world stocks moved ${(stocks5d * 100).toFixed(1)}% in 5 days.`;
  } else if (newsDir === 0 || priceDir === 0) {
    verdict = 'unclear';
    text = `No clear direction: headlines are ${mood.label}, world stocks moved ${(stocks5d * 100).toFixed(1)}% in 5 days.`;
  } else {
    verdict = 'diverging';
    text = `News and prices disagree: headlines are ${mood.label} but world stocks moved ${(stocks5d * 100).toFixed(1)}% in 5 days.`;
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
  { source: 'Google News', url: 'https://news.google.com/rss/search?q=global+stock+market+when:3d&hl=en-US&gl=US&ceid=US:en' },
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
export const chartUrl = (symbol: string) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1mo&interval=1d`;
