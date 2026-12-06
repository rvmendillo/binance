import { describe, expect, it } from 'vitest';
import { toRows } from '../src/ui/account.tsx';
import { buildOrder, floorToStep, getBridge, keyWarnings, parseAccount, parseRules, suggestOrder } from '../src/data/account.ts';

// shape of Binance /api/v3/exchangeInfo?symbol=ETHUSDT (filters trimmed to the ones used)
const info = {
  symbols: [
    {
      symbol: 'ETHUSDT',
      baseAsset: 'ETH',
      quoteAsset: 'USDT',
      filters: [
        { filterType: 'PRICE_FILTER', minPrice: '0.01000000', maxPrice: '1000000.00000000', tickSize: '0.01000000' },
        { filterType: 'LOT_SIZE', minQty: '0.00010000', maxQty: '9000.00000000', stepSize: '0.00010000' },
        { filterType: 'NOTIONAL', minNotional: '5.00000000', applyMinToMarket: true, maxNotional: '9000000.00000000' },
      ],
    },
  ],
};
const rules = parseRules(info as never, 'ETHUSDT');

describe('order rules', () => {
  it('parses lot size, tick size and minimum order value', () => {
    expect(rules).toEqual({ symbol: 'ETHUSDT', base: 'ETH', quote: 'USDT', stepSize: '0.00010000', minQty: 0.0001, tickSize: '0.01000000', minNotional: 5 });
    expect(() => parseRules(info as never, 'NOPEUSDT')).toThrow(/does not list/);
  });
  it('rounds down to the step without float noise', () => {
    expect(floorToStep(0.12345678, '0.00010000')).toBe('0.1234');
    expect(floorToStep(0.3, '0.00010000')).toBe('0.3000');
    expect(floorToStep(1.0000999, '0.0001')).toBe('1.0000');
    expect(floorToStep(1707.829, '0.01000000')).toBe('1707.82');
    expect(floorToStep(5, '1.00000000')).toBe('5');
    expect(floorToStep(0.1 + 0.2, '0.1')).toBe('0.3');
  });
});

describe('building orders', () => {
  const free = { base: 0.5, quote: 1000 };
  it('market buy spends a USDT amount', () => {
    const r = buildOrder({ symbol: 'ETHUSDT', side: 'BUY', type: 'MARKET', amount: 400.555 }, rules, 1700, free);
    expect(r.errors).toEqual([]);
    expect(r.params).toEqual({ symbol: 'ETHUSDT', side: 'BUY', type: 'MARKET', quoteOrderQty: '400.55' });
  });
  it('limit sell uses quantity and price on the exchange grid', () => {
    const r = buildOrder({ symbol: 'ETHUSDT', side: 'SELL', type: 'LIMIT', amount: 0.123456, price: 4000.129 }, rules, 1700, free);
    expect(r.params).toEqual({ symbol: 'ETHUSDT', side: 'SELL', type: 'LIMIT', quantity: '0.1234', price: '4000.12' });
    expect(r.notional).toBeCloseTo(0.1234 * 4000.129, 6);
  });
  it('refuses what Binance or the balance would refuse', () => {
    expect(buildOrder({ symbol: 'ETHUSDT', side: 'BUY', type: 'MARKET', amount: 2 }, rules, 1700, free).errors.join()).toMatch(/at least 5/);
    expect(buildOrder({ symbol: 'ETHUSDT', side: 'BUY', type: 'MARKET', amount: 5000 }, rules, 1700, free).errors.join()).toMatch(/1000.00 USDT free/);
    expect(buildOrder({ symbol: 'ETHUSDT', side: 'SELL', type: 'MARKET', amount: 0.6 }, rules, 1700, free).errors.join()).toMatch(/0.5 ETH free/);
    expect(buildOrder({ symbol: 'ETHUSDT', side: 'SELL', type: 'LIMIT', amount: 0.1 }, rules, 1700, free).errors.join()).toMatch(/limit price/);
    expect(buildOrder({ symbol: 'ETHUSDT', side: 'SELL', type: 'MARKET', amount: 0.00001 }, rules, 1700, free).errors.join()).toMatch(/Minimum quantity/);
    expect(buildOrder({ symbol: 'ETHUSDT', side: 'BUY', type: 'MARKET', amount: 0 }, rules, 1700, free).params).toBeUndefined();
  });
});

describe('suggestions (never orders)', () => {
  const base = { symbol: 'ETHUSDT', mode: 'long', freeBase: 0.4, freeQuote: 300, price: 1700 };
  it('plan BUY suggests the plan amount, capped by free USDT', () => {
    expect(suggestOrder({ ...base, action: 'BUY', planBuyUsdt: 392 })).toMatchObject({ side: 'BUY', type: 'MARKET', amount: 300 });
    expect(suggestOrder({ ...base, action: 'BUY', planBuyUsdt: 200 })?.amount).toBe(200);
  });
  it('plan SELL suggests selling everything free', () => {
    expect(suggestOrder({ ...base, action: 'SELL' })).toMatchObject({ side: 'SELL', amount: 0.4 });
  });
  it('allocator moves toward its target share', () => {
    // equity = 300 + 0.4*1700 = 980; target 50% = 490 in ETH; hold 680 -> sell 190 USDT worth
    const s = suggestOrder({ ...base, action: 'SELL', targetShare: 0.5 })!;
    expect(s.amount).toBeCloseTo(190 / 1700, 9);
    const b = suggestOrder({ ...base, freeBase: 0, action: 'BUY', targetShare: 0.5 })!;
    expect(b.amount).toBe(150);
  });
  it('HOLD, WAIT and dust give no suggestion', () => {
    expect(suggestOrder({ ...base, action: 'HOLD' })).toBeNull();
    expect(suggestOrder({ ...base, action: 'WAIT' })).toBeNull();
    expect(suggestOrder({ ...base, freeQuote: 3, action: 'BUY', planBuyUsdt: 100 })).toBeNull();
  });
});

describe('account parsing and key safety', () => {
  it('keeps non-zero balances', () => {
    const a = parseAccount({ canTrade: true, balances: [{ asset: 'ETH', free: '0.5', locked: '0' }, { asset: 'BNB', free: '0', locked: '0' }] });
    expect(a).toEqual({ canTrade: true, balances: [{ asset: 'ETH', free: 0.5, locked: 0 }] });
  });
  it('warns about withdrawal permission and missing IP restriction', () => {
    expect(keyWarnings({ enableWithdrawals: true, ipRestrict: false }).length).toBe(2);
    expect(keyWarnings({ enableWithdrawals: false, ipRestrict: true, enableSpotAndMarginTrading: true })).toEqual([]);
  });
  it('the bridge exists only inside the iPhone app', async () => {
    expect(getBridge({})).toBeNull();
    const calls: unknown[] = [];
    const b = getBridge({ webkit: { messageHandlers: { binance: { postMessage: async (m: unknown) => (calls.push(m), '{"ok":1}') } } } })!;
    expect(await b.call('status')).toEqual({ ok: 1 });
    expect(calls).toEqual([{ op: 'status', args: {} }]);
  });
});

describe('endpoint results', () => {
  it('shows the first list in a response, or the object itself', () => {
    expect(toRows([{ a: 1 }])).toEqual([{ a: 1 }]);
    expect(toRows({ total: 1, rows: [{ b: 2 }] })).toEqual([{ b: 2 }]);
    expect(toRows({ x: 1 })).toEqual([{ x: 1 }]);
    expect(toRows('nope')).toEqual([]);
  });
});

describe('trade buttons unlock only when all analysis converges', () => {
  const bull = { action: 'BUY' as const, D: 0.45, A: 0.9, B: 0.05, H: 0.5, votes: { bull: 80, bear: 10, neutral: 14 } };
  it('buy needs the strategy, 80% bullish weight, positive scores and 2:1 readings', async () => {
    const { convergence } = await import('../src/data/account.ts');
    expect(convergence(bull).buy).toBe(true);
    expect(convergence({ ...bull, action: 'WAIT' }).buy).toBe(false);
    expect(convergence({ ...bull, A: 0.7 }).buyWhy).toMatch(/70% of timeframes are bullish/);
    expect(convergence({ ...bull, D: 0.1 }).buy).toBe(false);
    expect(convergence({ ...bull, H: -0.1 }).buy).toBe(false);
    expect(convergence({ ...bull, votes: { bull: 30, bear: 20, neutral: 5 } }).buy).toBe(false);
    expect(convergence({ ...bull, D: Number.NaN }).buy).toBe(false);
    expect(convergence(bull).sell).toBe(false);
  });
  it('sell needs the mirror image, or the strategy itself saying SELL', async () => {
    const { convergence } = await import('../src/data/account.ts');
    const bear = { action: 'HOLD' as const, D: -0.4, A: 0.05, B: 0.95, H: -0.5, votes: { bull: 5, bear: 70, neutral: 20 } };
    expect(convergence(bear).sell).toBe(true);
    expect(convergence({ ...bear, B: 0.6 }).sell).toBe(false);
    expect(convergence({ ...bull, action: 'SELL' }).sell).toBe(true);
    // the live market today: plan says BUY but every timeframe is bearish -> buy stays locked
    expect(convergence({ ...bear, action: 'BUY' }).buy).toBe(false);
  });
});
