/**
 * Real Binance account features, through the iPhone app's native bridge.
 *
 * The page never holds the API secret and cannot place an order on its own: it asks
 * the native side, which signs requests with the key stored in the iOS Keychain and
 * shows a native confirmation dialog before any order or cancellation is sent.
 * There is no automatic trading: suggestions are only ever turned into an order
 * ticket the user reviews, checks and confirms.
 */

export interface Bridge {
  call<T = unknown>(op: string, args?: Record<string, unknown>): Promise<T>;
}

interface WebkitHandler {
  postMessage(msg: unknown): Promise<unknown>;
}

/** The native bridge, or null in a normal browser (account features need the iPhone app). */
export function getBridge(w: unknown = typeof window !== 'undefined' ? window : undefined): Bridge | null {
  const h = (w as { webkit?: { messageHandlers?: { binance?: WebkitHandler } } } | undefined)?.webkit?.messageHandlers?.binance;
  if (!h) return null;
  return {
    async call<T>(op: string, args: Record<string, unknown> = {}) {
      const raw = await h.postMessage({ op, args });
      return (typeof raw === 'string' ? JSON.parse(raw) : raw) as T;
    },
  };
}

export interface Balance {
  asset: string;
  free: number;
  locked: number;
}

export interface AccountInfo {
  canTrade: boolean;
  balances: Balance[];
}

export function parseAccount(raw: { canTrade?: boolean; balances?: { asset: string; free: string; locked: string }[] }): AccountInfo {
  return {
    canTrade: Boolean(raw.canTrade),
    balances: (raw.balances ?? [])
      .map((b) => ({ asset: b.asset, free: Number(b.free), locked: Number(b.locked) }))
      .filter((b) => b.free + b.locked > 0),
  };
}

export interface Restrictions {
  enableReading?: boolean;
  enableSpotAndMarginTrading?: boolean;
  enableWithdrawals?: boolean;
  ipRestrict?: boolean;
}

/** Plain-language warnings about the key's permissions. */
export function keyWarnings(r: Restrictions): string[] {
  const w: string[] = [];
  if (r.enableWithdrawals && !r.ipRestrict) w.push('This key can withdraw funds from any IP address. Restrict it to your own IP in Binance API Management.');
  else if (!r.ipRestrict) w.push('This key works from any IP address. Restricting it to trusted IPs is safer.');
  if (r.enableSpotAndMarginTrading === false) w.push('Spot trading is off for this key, so orders will be rejected. Balances and history still work.');
  return w;
}

/** Lot and price rules for a symbol, from the public exchangeInfo endpoint. */
export interface SymbolRules {
  symbol: string;
  base: string;
  quote: string;
  stepSize: string;
  minQty: number;
  tickSize: string;
  minNotional: number;
}

export function parseRules(info: { symbols?: { symbol: string; baseAsset: string; quoteAsset: string; filters: Record<string, string>[] }[] }, symbol: string): SymbolRules {
  const s = info.symbols?.find((x) => x.symbol === symbol);
  if (!s) throw new Error(`Binance does not list ${symbol}.`);
  const f = (type: string) => s.filters.find((x) => x.filterType === type) ?? {};
  const lot = f('LOT_SIZE');
  const price = f('PRICE_FILTER');
  const notional = f('NOTIONAL').minNotional ?? f('MIN_NOTIONAL').minNotional ?? '0';
  return {
    symbol,
    base: s.baseAsset,
    quote: s.quoteAsset,
    stepSize: lot.stepSize ?? '0.00000001',
    minQty: Number(lot.minQty ?? 0),
    tickSize: price.tickSize ?? '0.01',
    minNotional: Number(notional),
  };
}

const decimalsOf = (step: string) => {
  const t = step.replace(/0+$/, '');
  const i = t.indexOf('.');
  return i < 0 ? 0 : t.length - i - 1;
};

/** Round a value DOWN to a multiple of `step` and format it exactly (no float noise). */
export function floorToStep(value: number, step: string): string {
  const d = decimalsOf(step);
  const scale = 10 ** d;
  const stepUnits = Math.round(Number(step) * scale);
  const units = Math.floor(Math.round(value * scale * 1e6) / 1e6 / stepUnits) * stepUnits;
  return (units / scale).toFixed(d);
}

export type OrderType = 'MARKET' | 'LIMIT';
export type Side = 'BUY' | 'SELL';

export interface OrderDraft {
  symbol: string;
  side: Side;
  type: OrderType;
  /** BUY market: USDT to spend. Otherwise: coin quantity. */
  amount: number;
  price?: number;
}

export interface OrderParams {
  symbol: string;
  side: Side;
  type: OrderType;
  quantity?: string;
  quoteOrderQty?: string;
  price?: string;
}

/** Turn a draft into exact exchange parameters, or explain what is wrong. */
export function buildOrder(d: OrderDraft, rules: SymbolRules, lastPrice: number, free: { base: number; quote: number }): { params?: OrderParams; errors: string[]; notional: number } {
  const errors: string[] = [];
  if (!(d.amount > 0)) errors.push('Enter an amount.');
  const price = d.type === 'LIMIT' ? d.price ?? 0 : lastPrice;
  if (d.type === 'LIMIT' && !(price > 0)) errors.push('Enter a limit price.');
  const params: OrderParams = { symbol: rules.symbol, side: d.side, type: d.type };
  let notional = 0;
  if (d.side === 'BUY' && d.type === 'MARKET') {
    const q = floorToStep(d.amount, '0.01'); // USDT amounts to the cent
    params.quoteOrderQty = q;
    notional = Number(q);
    if (notional > free.quote + 1e-9) errors.push(`You have ${free.quote.toFixed(2)} ${rules.quote} free.`);
  } else {
    const qty = floorToStep(d.amount, rules.stepSize);
    params.quantity = qty;
    if (Number(qty) < rules.minQty || Number(qty) <= 0) errors.push(`Minimum quantity is ${rules.minQty} ${rules.base}.`);
    if (d.type === 'LIMIT') params.price = floorToStep(price, rules.tickSize);
    notional = Number(qty) * price;
    if (d.side === 'SELL' && Number(qty) > free.base + 1e-12) errors.push(`You have ${free.base} ${rules.base} free.`);
    if (d.side === 'BUY' && notional > free.quote + 1e-9) errors.push(`You have ${free.quote.toFixed(2)} ${rules.quote} free.`);
  }
  if (notional > 0 && notional < rules.minNotional) errors.push(`Binance needs at least ${rules.minNotional} ${rules.quote} per order.`);
  return errors.length ? { errors, notional } : { params, errors, notional };
}

export interface Suggestion {
  symbol: string;
  side: Side;
  type: OrderType;
  amount: number;
  why: string;
}

/**
 * Turn the app's current decision into a suggested order for the real account.
 * Only a suggestion: the user edits, checks and confirms it, or ignores it.
 */
export function suggestOrder(input: {
  symbol: string;
  action: 'BUY' | 'SELL' | 'HOLD' | 'WAIT';
  mode: string;
  freeBase: number;
  freeQuote: number;
  price: number;
  /** For the plan: the buy amount in USDT (already converted from pesos). */
  planBuyUsdt?: number;
  /** For allocators: target share of the account in the coin. */
  targetShare?: number;
  /** For trades: share of the account to put in (risk per trade / stop distance). */
  tradeShare?: number;
}): Suggestion | null {
  const { symbol, action, freeBase, freeQuote, price } = input;
  const equity = freeQuote + freeBase * price;
  if (action === 'BUY') {
    let usdt = 0;
    let why = '';
    if (input.planBuyUsdt) {
      usdt = input.planBuyUsdt;
      why = 'Your plan buys this amount while ETH is in your zone.';
    } else if (input.targetShare !== undefined) {
      usdt = Math.max(0, input.targetShare * equity - freeBase * price);
      why = `The allocator targets ${(input.targetShare * 100).toFixed(0)}% of your account in this coin.`;
    } else if (input.tradeShare !== undefined) {
      usdt = input.tradeShare * equity;
      why = 'Sized so a stop-out loses about your risk per trade.';
    }
    usdt = Math.min(usdt, freeQuote);
    return usdt >= 5 ? { symbol, side: 'BUY', type: 'MARKET', amount: Math.floor(usdt * 100) / 100, why } : null;
  }
  if (action === 'SELL') {
    let qty = freeBase;
    let why = 'Your plan sells everything at the target.';
    if (input.targetShare !== undefined) {
      qty = Math.max(0, freeBase - (input.targetShare * equity) / price);
      why = `The allocator targets ${(input.targetShare * 100).toFixed(0)}% of your account in this coin.`;
    }
    return qty * price >= 5 ? { symbol, side: 'SELL', type: 'MARKET', amount: qty, why } : null;
  }
  return null;
}

export interface ConvergenceInput {
  action: 'BUY' | 'SELL' | 'HOLD' | 'WAIT';
  /** Weighted score, bullish agreement, bearish agreement, big-picture score. */
  D: number;
  A: number;
  B: number;
  H: number;
  votes: { bull: number; bear: number; neutral: number };
  /** Combined world-news score in [-1, 1]; null or missing when no news is loaded. */
  news?: number | null;
}

export interface Convergence {
  buy: boolean;
  sell: boolean;
  /** Why buying / selling is not enabled right now. */
  buyWhy: string;
  sellWhy: string;
  /** Set when news was not available, so the gate used the price checks alone. */
  newsNote?: string;
}

/**
 * Trade buttons unlock only when every layer agrees:
 * BUY  = contrarian: the strategy says BUY (price in or below your zone) AND the market
 *        is in a converged bearish moment: at least 80% of timeframe weight bearish,
 *        overall and big-picture scores clearly negative, bearish readings 2 to 1.
 *        Buying happens on fear, not when most of the market is buying.
 * SELL = the mirror image: a converged bullish moment (at least 80% bullish, scores
 *        clearly positive, bullish readings 2 to 1), or the strategy itself says SELL
 *        (e.g. your plan's target was hit). Sell into strength, not into panic.
 */
export function convergence(x: ConvergenceInput, minAgree = 0.8, minScore = 0.2): Convergence {
  const ok = (v: number) => Number.isFinite(v);
  const why = (checks: [boolean, string][]) => checks.filter(([pass]) => !pass).map(([, m]) => m);
  const b = why([
    [x.action === 'BUY', 'price is not in or below your buy zone'],
    [ok(x.B) && x.B >= minAgree, `only ${Math.round((x.B || 0) * 100)}% of timeframes are bearish (buys wait for at least ${minAgree * 100}%)`],
    [ok(x.D) && x.D <= -minScore, `overall score ${ok(x.D) ? x.D.toFixed(2) : '–'} is not below -${minScore}`],
    [ok(x.H) && x.H < 0, 'the higher timeframes are not bearish'],
    [x.votes.bear >= 2 * Math.max(1, x.votes.bull), `algorithms split ${x.votes.bull} bullish / ${x.votes.bear} bearish`],
    ...newsCheck(x.news, -1),
  ]);
  const s = why([
    [ok(x.A) && x.A >= minAgree, `only ${Math.round((x.A || 0) * 100)}% of timeframes are bullish (sells wait for at least ${minAgree * 100}% or your target)`],
    [ok(x.D) && x.D >= minScore, `overall score ${ok(x.D) ? x.D.toFixed(2) : '–'} is not above ${minScore}`],
    [ok(x.H) && x.H > 0, 'the higher timeframes are not bullish'],
    [x.votes.bull >= 2 * Math.max(1, x.votes.bear), `algorithms split ${x.votes.bull} bullish / ${x.votes.bear} bearish`],
    ...newsCheck(x.news, 1),
  ]);
  // a sell from your own target does not wait for news
  const sell = x.action === 'SELL' || s.length === 0;
  const out: Convergence = { buy: b.length === 0, sell, buyWhy: b.join('; '), sellWhy: sell ? '' : s.join('; ') };
  if (!hasNews(x.news)) out.newsNote = 'news not counted (no news loaded)';
  return out;
}

/** Mood band for the news check (same as the news engine). */
export const NEWS_BAND = 0.1;
const hasNews = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);
/** Buys need fearful (bearish) news, sells from strength need greedy (bullish) news. Missing news adds no check. */
function newsCheck(n: number | null | undefined, dir: 1 | -1): [boolean, string][] {
  if (!hasNews(n)) return [];
  const pass = dir < 0 ? n < -NEWS_BAND : n > NEWS_BAND; // strict, same as the news engine's labels
  return [[pass, `world news is ${n > NEWS_BAND ? 'bullish' : n < -NEWS_BAND ? 'bearish' : 'mixed'} (${n >= 0 ? '+' : ''}${n.toFixed(2)}); ${dir < 0 ? 'buys wait for bearish news' : 'sells wait for bullish news or your target'}`]];
}

/** One network a coin can be withdrawn on (from /sapi/v1/capital/config/getall). */
export interface WithdrawNetwork {
  network: string;
  name: string;
  withdrawEnable: boolean;
  withdrawFee: number;
  withdrawMin: number;
  withdrawMax: number;
  withdrawIntegerMultiple: string;
  addressRegex: string;
  memoRegex: string;
  sameAddress: boolean;
}

export function parseNetworks(config: unknown, coin: string): WithdrawNetwork[] {
  const c = (Array.isArray(config) ? config : []).find((x: { coin?: string }) => x.coin === coin) as { networkList?: Record<string, unknown>[] } | undefined;
  return (c?.networkList ?? []).map((n) => ({
    network: String(n.network),
    name: String(n.name ?? n.network),
    withdrawEnable: Boolean(n.withdrawEnable),
    withdrawFee: Number(n.withdrawFee),
    withdrawMin: Number(n.withdrawMin),
    withdrawMax: Number(n.withdrawMax),
    withdrawIntegerMultiple: String(n.withdrawIntegerMultiple ?? '0.00000001'),
    addressRegex: String(n.addressRegex ?? ''),
    memoRegex: String(n.memoRegex ?? ''),
    sameAddress: Boolean(n.sameAddress),
  }));
}

/** Check a withdrawal against Binance's own rules for the network. */
export function checkWithdraw(w: { address: string; tag: string; amount: number }, n: WithdrawNetwork | undefined, free: number): { amount?: string; errors: string[] } {
  const errors: string[] = [];
  if (!n) return { errors: ['Choose a network.'] };
  if (!n.withdrawEnable) errors.push(`Binance has paused withdrawals on ${n.name}.`);
  const addr = w.address.trim();
  let ok = false;
  try {
    ok = n.addressRegex ? new RegExp(n.addressRegex).test(addr) : /^[A-Za-z0-9:_.-]{10,128}$/.test(addr);
  } catch {
    ok = false;
  }
  if (!ok) errors.push(`This is not a valid ${n.name} address.`);
  if (n.sameAddress && !w.tag.trim()) errors.push('This network needs a memo / tag. Sending without it can lose the funds.');
  const amount = floorToStep(w.amount, n.withdrawIntegerMultiple && Number(n.withdrawIntegerMultiple) > 0 ? n.withdrawIntegerMultiple : '0.00000001');
  const a = Number(amount);
  if (!(a > 0)) errors.push('Enter an amount.');
  else {
    if (a < n.withdrawMin) errors.push(`Minimum is ${n.withdrawMin}.`);
    if (n.withdrawMax > 0 && a > n.withdrawMax) errors.push(`Maximum is ${n.withdrawMax}.`);
    if (a > free + 1e-12) errors.push(`You have ${free} free.`);
    if (a <= n.withdrawFee) errors.push(`The network fee (${n.withdrawFee}) is larger than the amount.`);
  }
  return errors.length ? { errors } : { amount, errors };
}

/** An address saved in the user's Binance address book. */
export interface SavedAddress {
  name: string;
  coin: string;
  network: string;
  address: string;
  addressTag: string;
  whitelisted: boolean;
}

export function parseSavedAddresses(raw: unknown): SavedAddress[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((a: Record<string, unknown>) => a && typeof a.address === 'string')
    .map((a: Record<string, unknown>) => ({
      name: String(a.name ?? ''),
      coin: String(a.coin ?? ''),
      network: String(a.network ?? ''),
      address: String(a.address),
      addressTag: String(a.addressTag ?? ''),
      whitelisted: Boolean(a.whiteStatus),
    }));
}

/** Saved addresses usable for this coin (Binance stores some for any coin on a network). */
export function addressesFor(list: SavedAddress[], coin: string, networks: string[]): SavedAddress[] {
  return list.filter((a) => (!a.coin || a.coin === coin) && networks.includes(a.network));
}
