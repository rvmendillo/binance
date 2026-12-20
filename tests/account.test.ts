import { describe, expect, it } from 'vitest';
import { toRows } from '../src/ui/account.tsx';
import { addressesFor, parseSavedAddresses, checkWithdraw, parseNetworks, buildOrder, floorToStep, getBridge, keyWarnings, parseAccount, parseRules, suggestOrder, convergence } from '../src/data/account.ts';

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
    expect(keyWarnings({ enableWithdrawals: true, ipRestrict: false })).toEqual([expect.stringMatching(/withdraw funds from any IP/)]);
    expect(keyWarnings({ enableWithdrawals: true, ipRestrict: true, enableSpotAndMarginTrading: true })).toEqual([]);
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
  const fear = { action: 'BUY' as const, D: -0.45, A: 0.05, B: 0.9, H: -0.5, votes: { bull: 10, bear: 80, neutral: 14 } };
  it('buy is contrarian: plan says BUY and every layer is bearish', async () => {
    const { convergence } = await import('../src/data/account.ts');
    expect(convergence(fear).buy).toBe(true);
    // the live market today: price in the zone, every timeframe bearish -> buy unlocked
    expect(convergence({ action: 'BUY', D: -0.41, A: 0, B: 1, H: -0.45, votes: { bull: 20, bear: 61, neutral: 23 } }).buy).toBe(true);
    expect(convergence({ ...fear, action: 'WAIT' }).buy).toBe(false);
    expect(convergence({ ...fear, B: 0.7 }).buyWhy).toMatch(/70% of timeframes are bearish/);
    expect(convergence({ ...fear, D: -0.1 }).buy).toBe(false);
    expect(convergence({ ...fear, H: 0.1 }).buy).toBe(false);
    expect(convergence({ ...fear, votes: { bull: 30, bear: 40, neutral: 5 } }).buy).toBe(false);
    expect(convergence({ ...fear, D: Number.NaN }).buy).toBe(false);
    // when most of the market is bullish, buying stays locked
    expect(convergence({ action: 'BUY', D: 0.5, A: 0.95, B: 0.02, H: 0.6, votes: { bull: 90, bear: 5, neutral: 9 } }).buy).toBe(false);
  });
  it('sell is the mirror: a converged bullish moment, or the strategy itself saying SELL', async () => {
    const { convergence } = await import('../src/data/account.ts');
    const greed = { action: 'HOLD' as const, D: 0.5, A: 0.95, B: 0.02, H: 0.6, votes: { bull: 90, bear: 5, neutral: 9 } };
    expect(convergence(greed).sell).toBe(true);
    expect(convergence({ ...greed, A: 0.6 }).sell).toBe(false);
    expect(convergence({ ...fear, action: 'HOLD' }).sell).toBe(false); // never sell into panic
    expect(convergence({ ...fear, action: 'SELL' }).sell).toBe(true); // unless your target says so
    expect(convergence(fear).sell).toBe(false);
  });
});

describe('withdrawals', () => {
  // shape of /sapi/v1/capital/config/getall (one coin, trimmed)
  const config = [{ coin: 'ETH', networkList: [
    { network: 'ETH', name: 'Ethereum (ERC20)', withdrawEnable: true, withdrawFee: '0.0008', withdrawMin: '0.0016', withdrawMax: '10000', withdrawIntegerMultiple: '0.00000001', addressRegex: '^(0x)[0-9A-Fa-f]{40}$', memoRegex: '', sameAddress: false },
    { network: 'ARBITRUM', name: 'Arbitrum One', withdrawEnable: false, withdrawFee: '0.0001', withdrawMin: '0.0002', withdrawMax: '10000', withdrawIntegerMultiple: '0.00000001', addressRegex: '^(0x)[0-9A-Fa-f]{40}$', memoRegex: '', sameAddress: false },
  ] }, { coin: 'XRP', networkList: [{ network: 'XRP', name: 'Ripple', withdrawEnable: true, withdrawFee: '0.2', withdrawMin: '1', withdrawMax: '0', withdrawIntegerMultiple: '0.000001', addressRegex: '^r[1-9A-HJ-NP-Za-km-z]{25,34}$', memoRegex: '^((?!0)[0-9]{1,10})$', sameAddress: true }] }];
  const eth = parseNetworks(config, 'ETH');
  const addr = '0x' + 'a'.repeat(40);
  it('reads networks, fees and limits', () => {
    expect(eth.map((n) => n.network)).toEqual(['ETH', 'ARBITRUM']);
    expect(eth[0]).toMatchObject({ withdrawFee: 0.0008, withdrawMin: 0.0016, withdrawEnable: true });
    expect(parseNetworks(config, 'NOPE')).toEqual([]);
  });
  it('accepts a valid withdrawal and rounds the amount', () => {
    expect(checkWithdraw({ address: addr, tag: '', amount: 0.123456789 }, eth[0], 1)).toEqual({ amount: '0.12345678', errors: [] });
  });
  it('rejects wrong addresses, paused networks, limits, balance and missing memo', () => {
    const e = (w: { address: string; tag: string; amount: number }, n = eth[0], free = 1) => checkWithdraw(w, n, free).errors.join(' ');
    expect(e({ address: '0x123', tag: '', amount: 0.1 })).toMatch(/not a valid Ethereum/);
    expect(e({ address: 'rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY', tag: '', amount: 0.1 })).toMatch(/not a valid/);
    expect(e({ address: addr, tag: '', amount: 0.1 }, eth[1])).toMatch(/paused/);
    expect(e({ address: addr, tag: '', amount: 0.001 })).toMatch(/Minimum is 0.0016/);
    expect(e({ address: addr, tag: '', amount: 2 })).toMatch(/You have 1 free/);
    expect(e({ address: addr, tag: '', amount: 0 })).toMatch(/Enter an amount/);
    const xrp = parseNetworks(config, 'XRP')[0];
    expect(e({ address: 'rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY', tag: '', amount: 5 }, xrp, 10)).toMatch(/memo/);
    expect(checkWithdraw({ address: 'rPEPPER7kfTD9w2To4CQk6UCfuHM9c6GDY', tag: '12345', amount: 5 }, xrp, 10).errors).toEqual([]);
    expect(checkWithdraw({ address: addr, tag: '', amount: 1 }, undefined, 1).errors).toEqual(['Choose a network.']);
  });
});

describe('saved addresses', () => {
  it('parses the address book and keeps only usable networks for the coin', () => {
    const book = parseSavedAddresses([
      { name: 'Ledger', coin: 'ETH', network: 'ETH', address: '0xabc', addressTag: '', whiteStatus: true },
      { name: 'Any coin', coin: '', network: 'ARBITRUM', address: '0xdef', addressTag: '' },
      { name: 'XRP', coin: 'XRP', network: 'XRP', address: 'rXYZ', addressTag: '123' },
      { bad: true },
    ]);
    expect(book).toHaveLength(3);
    expect(addressesFor(book, 'ETH', ['ETH', 'ARBITRUM']).map((a) => a.name)).toEqual(['Ledger', 'Any coin']);
    expect(addressesFor(book, 'ETH', ['ETH']).map((a) => a.name)).toEqual(['Ledger']);
    expect(addressesFor(book, 'XRP', ['XRP'])[0].addressTag).toBe('123');
  });
});

describe('convergence with world news', () => {
  const bearish = { action: 'BUY' as const, D: -0.5, A: 0, B: 0.9, H: -0.3, votes: { bull: 1, bear: 5, neutral: 0 } };
  const bullish = { action: 'HOLD' as const, D: 0.5, A: 0.9, B: 0, H: 0.3, votes: { bull: 5, bear: 1, neutral: 0 } };
  it('bullish news blocks a contrarian buy and names the news', () => {
    const g = convergence({ ...bearish, news: 0.4 });
    expect(g.buy).toBe(false);
    expect(g.buyWhy).toMatch(/world news is bullish/);
    expect(convergence({ ...bearish, news: -0.4 }).buy).toBe(true);
  });
  it('bearish news blocks a sell from strength', () => {
    expect(convergence({ ...bullish, news: -0.3 }).sell).toBe(false);
    expect(convergence({ ...bullish, news: 0.3 }).sell).toBe(true);
  });
  it('a sell from your target does not wait for news', () => {
    expect(convergence({ ...bullish, action: 'SELL', news: -0.9 }).sell).toBe(true);
  });
  it('no news: price checks alone, with a note', () => {
    const g = convergence({ ...bearish, news: null });
    expect(g.buy).toBe(true);
    expect(g.newsNote).toMatch(/news not counted/);
    expect(convergence({ ...bearish, news: -0.4 }).newsNote).toBeUndefined();
  });
});

describe('news gate edge', () => {
  const bearish = { action: 'BUY' as const, D: -0.5, A: 0, B: 0.9, H: -0.3, votes: { bull: 1, bear: 5, neutral: 0 } };
  it('exactly -0.10 is mixed, not bearish: buy stays locked', () => {
    expect(convergence({ ...bearish, news: -0.1 }).buy).toBe(false);
    expect(convergence({ ...bearish, news: -0.1001 }).buy).toBe(true);
  });
});
