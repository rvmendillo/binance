// End-to-end tests of the built app (dist/index.html) in Chromium with an iPhone
// viewport. Binance REST and WebSocket traffic is mocked so results are deterministic.
// Run: npm run build && npm run e2e
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright'); // pre-installed globally

const html = readFileSync(new URL('../dist/index.html', import.meta.url));
const ethDaily = JSON.parse(readFileSync(new URL('../tests/fixtures/eth-1d-history.json', import.meta.url))).rows;
const usdphp = readFileSync(new URL('../tests/fixtures/usdphp.json', import.meta.url), 'utf8');
const NOW = Date.parse('2026-11-01T06:00:00Z'); // the fixture ends with the 2026-10-31 daily candle
const DAY = 86_400_000;
const IV = { '1m': 60e3, '15m': 900e3, '1h': 3600e3, '1d': DAY };

/** Deterministic synthetic candles for anything except ETH daily (which is real data). */
function synth(symbol, interval, start, end) {
  const ms = IV[interval];
  let seed = [...symbol + interval].reduce((a, ch) => a * 31 + ch.charCodeAt(0), 7) >>> 0;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const rows = [];
  const first = Math.floor(start / ms) * ms;
  const t0 = Math.floor((NOW - 400 * DAY) / ms) * ms;
  let p = symbol.startsWith('ETH') ? 2400 : 100;
  for (let t = t0; t + ms <= end + ms; t += ms) {
    const o = p;
    p = p * Math.exp(0.004 * (rnd() - 0.5) * Math.sqrt(ms / 60e3) * 0.3);
    const h = Math.max(o, p) * (1 + 0.001 * rnd());
    const l = Math.min(o, p) * (1 - 0.001 * rnd());
    if (t >= first) rows.push([t, o.toFixed(4), h.toFixed(4), l.toFixed(4), p.toFixed(4), (100 + 50 * rnd()).toFixed(3), t + ms - 1, '0', 10, '0', '0', '0']);
  }
  return rows;
}

function klines(url) {
  const q = new URL(url).searchParams;
  const symbol = q.get('symbol');
  const interval = q.get('interval');
  const start = Number(q.get('startTime') ?? 0);
  const end = Math.min(Number(q.get('endTime') ?? NOW), NOW);
  const limit = Number(q.get('limit') ?? 500);
  let rows;
  if (symbol === 'ETHUSDT' && interval === '1d') {
    rows = ethDaily.filter((r) => r[0] >= start && r[0] <= end).map((r) => [r[0], String(r[1]), String(r[2]), String(r[3]), String(r[4]), String(r[5]), r[0] + DAY - 1, '0', 1, '0', '0', '0']);
    // the forming candle of "today"
    if (end >= Date.UTC(2026, 10, 1)) rows.push([Date.UTC(2026, 10, 1), '2500', '2510', '2490', '2505', '10', Date.UTC(2026, 10, 1) + DAY - 1, '0', 1, '0', '0', '0']);
  } else {
    rows = synth(symbol, interval, start, end);
  }
  return rows.slice(0, limit);
}

let server;
let base;
let browser;
before(async () => {
  server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(html);
  }).listen(0);
  base = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

/** New page with mocked Binance. `rest` can override the REST handler. */
async function open({ viewport, rest, ws = 'ok', settings, fx = 'ok', bridge = false } = {}) {
  const ctx = await browser.newContext({ ...devices['iPhone 14'], deviceScaleFactor: 1, ...(viewport ? { viewport } : {}) });
  const page = await ctx.newPage();
  await page.clock.install({ time: NOW });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  if (settings) await page.addInitScript((s) => localStorage.setItem('confluence.settings.v2', JSON.stringify(s)), settings);
  // exchange rates: Frankfurter history, and the two "latest rate" fallbacks
  if (bridge) {
    // stand-in for the iPhone app's native bridge; records every call
    const dir = new URL('../tests/fixtures/news/', import.meta.url);
    const news = Object.fromEntries(['google.xml', 'marketwatch.xml', 'gspc-1h.json'].map((f) => [f, readFileSync(new URL(f, dir), 'utf8')]));
    await page.addInitScript((n) => { window.__news = n; }, news);
    await page.addInitScript(() => {
      const st = { connected: false };
      window.__bridgeCalls = [];
      const reply = (o) => Promise.resolve(JSON.stringify(o));
      window.webkit = { messageHandlers: { binance: { postMessage: (m) => {
        window.__bridgeCalls.push(m);
        switch (m.op) {
          case 'status': return reply({ connected: st.connected, apiKey: st.connected ? 'abcd…wxyz' : '' });
          case 'saveKeys': st.connected = true; return reply({ enableReading: true, enableSpotAndMarginTrading: true, enableWithdrawals: true, ipRestrict: false });
          case 'clearKeys': st.connected = false; return reply({ connected: false });
          case 'account': return reply({ canTrade: true, balances: [{ asset: 'USDT', free: '1000.00', locked: '0' }, { asset: 'ETH', free: '0.30000000', locked: '0' }, { asset: 'LDBNB', free: '1.5', locked: '0' }, { asset: 'WBETH', free: '0.2', locked: '0' }] });
          case 'openOrders': return reply([]);
          case 'myTrades': return reply([{ id: 1, price: '1600.00', qty: '0.1', quoteQty: '160', isBuyer: true, time: 1790000000000, commission: '0.0001', commissionAsset: 'ETH' }]);
          case 'restrictions': return reply({ enableReading: true, enableSpotAndMarginTrading: true, enableWithdrawals: true, ipRestrict: false });
          case 'testOrder': return reply({});
          case 'withdraw': return reply({ id: 'w-123' });
          case 'fetchText': {
            const u = m.args.url;
            if (u.includes('finance.yahoo.com/rss')) {
              // fresh, clearly bearish headlines so the combined score does not depend on the fixture's age
              const items = Array.from({ length: 8 }, (_, i) => `<item><title>Stocks plunge as recession fears grow ${i}</title><link>https://example.com/${i}</link><pubDate>${new Date(Date.now() - i * 600000).toUTCString()}</pubDate></item>`).join('');
              return reply({ text: `<?xml version="1.0"?><rss><channel>${items}</channel></rss>` });
            }
            const f = u.includes('google') ? 'google.xml' : u.includes('dowjones') ? 'marketwatch.xml' : u.includes('/chart/') ? 'gspc-1h.json' : null;
            return f ? reply({ text: window.__news[f] }) : Promise.reject(new Error('URL not allowed.'));
          }
          case 'read': if (m.args.endpoint === 'withdrawAddresses') return reply([{ name: 'Ledger', coin: 'ETH', network: 'ETH', address: '0x' + 'c'.repeat(40), addressTag: '', whiteStatus: true }, { name: 'Old BSC', coin: 'ETH', network: 'BSC', address: '0x' + 'd'.repeat(40), addressTag: '', whiteStatus: false }]);
            if (m.args.endpoint === 'coinConfig') return reply([{ coin: 'BTC', networkList: [{ network: 'BTC', name: 'Bitcoin', withdrawEnable: true, withdrawFee: '0.0001', withdrawMin: '0.001', withdrawMax: '100', withdrawIntegerMultiple: '0.00000001', addressRegex: '^(bc1|[13])[a-zA-HJ-NP-Z0-9]{25,62}$', memoRegex: '', sameAddress: false }] }, { coin: 'ETH', networkList: [{ network: 'ETH', name: 'Ethereum (ERC20)', withdrawEnable: true, withdrawFee: '0.0008', withdrawMin: '0.0016', withdrawMax: '10000', withdrawIntegerMultiple: '0.00000001', addressRegex: '^(0x)[0-9A-Fa-f]{40}$', memoRegex: '', sameAddress: false }] }]);
            return reply(m.args.endpoint === 'allOrders' ? [{ orderId: 7, side: 'BUY', status: 'FILLED', price: '0', origQty: '0.2', time: 1790000000000 }] : { rows: [] });
          case 'cancelAll': case 'placeOco': case 'ethStake': case 'ethRedeem': return reply({});
          case 'placeOrder': return reply({ orderId: 42, status: 'FILLED', executedQty: '0.1735', cummulativeQuoteQty: '391.80' });
          default: return Promise.reject(new Error('unknown op'));
        }
      } } } };
    });
  }
  const fxCalls = [];
  await page.route(/frankfurter\.dev|open\.er-api\.com|currency-api/, (route) => {
    fxCalls.push(route.request().url());
    if (fx === 'fail') return route.fulfill({ status: 503, body: '{}' });
    if (route.request().url().includes('frankfurter')) return route.fulfill({ body: usdphp, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' } });
    return route.fulfill({ status: 404, body: '{}' });
  });
  await page.route(/binance\.(vision|com)\/api\/v3\//, async (route) => {
    const url = route.request().url();
    if (rest) {
      const r = await rest(url);
      if (r) return route.fulfill(r);
    }
    if (url.includes('/api/v3/time')) return route.fulfill({ json: { serverTime: await route.request().frame().page().evaluate(() => Date.now()) }, headers: { 'access-control-allow-origin': '*' } });
    if (url.includes('/klines')) return route.fulfill({ json: klines(url), headers: { 'access-control-allow-origin': '*' } });
    if (url.includes('/ticker/price')) return route.fulfill({ json: { symbol: 'WBETHETH', price: '1.11' }, headers: { 'access-control-allow-origin': '*' } });
    if (url.includes('/exchangeInfo') && url.includes('WBETH')) { const sym = new URL(url).searchParams.get('symbol'); return route.fulfill({ json: { symbols: [{ symbol: sym, baseAsset: 'WBETH', quoteAsset: sym.slice(5), filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.00001000' }, { filterType: 'LOT_SIZE', minQty: '0.00010000', stepSize: '0.00010000' }, { filterType: 'NOTIONAL', minNotional: '0.00100000' }] }] }, headers: { 'access-control-allow-origin': '*' } }); }
    if (url.includes('/exchangeInfo')) return route.fulfill({ json: { symbols: [{ symbol: 'ETHUSDT', baseAsset: 'ETH', quoteAsset: 'USDT', filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.01000000' }, { filterType: 'LOT_SIZE', minQty: '0.00010000', stepSize: '0.00010000' }, { filterType: 'NOTIONAL', minNotional: '5.00000000' }] }] }, headers: { 'access-control-allow-origin': '*' } });
    if (url.includes('/ticker/24hr')) {
      const syms = JSON.parse(new URL(url).searchParams.get('symbols'));
      return route.fulfill({ json: syms.map((s) => ({ symbol: s, lastPrice: s === 'ETHUSDT' ? '2505' : '100', priceChangePercent: '1.5', highPrice: '0', lowPrice: '0', quoteVolume: '0' })), headers: { 'access-control-allow-origin': '*' } });
    }
    return route.fulfill({ status: 404, body: '{}' });
  });
  const sockets = [];
  const messages = [];
  await page.routeWebSocket(/binance\.(vision|com)/, (sock) => {
    if (ws === 'fail') {
      sock.close();
      return;
    }
    sockets.push(sock);
    sock.onMessage((m) => messages.push({ at: Date.now(), msg: JSON.parse(String(m)) }));
  });
  await page.goto(base);
  return { ctx, page, errors, sockets, messages, fxCalls };
}


/** Make the ETH long-term view look fully converged (all timeframes agree) for testing the unlock. */
async function forceConverge(page, action) {
  await page.evaluate((action) => {
    const c = window.__confluence;
    const v = c.views.get('ETHUSDT|long');
    // buys unlock in converged bearish moments, sells in converged bullish ones (contrarian)
    const bull = action === 'SELL';
    v.decision = { ...v.decision, action };
    v.snapshot = { ...v.snapshot, D: bull ? 0.5 : -0.5, A: bull ? 0.95 : 0.02, B: bull ? 0.02 : 0.95, H: bull ? 0.6 : -0.6, votes: bull ? { bull: 90, bear: 5, neutral: 9 } : { bull: 5, bear: 90, neutral: 9 } };
    c.emit();
  }, action);
}

const decision = async (page) => (await page.textContent('.decision')).replace(/\s+/g, ' ');

test('loads ETH long-term from history and shows a decision with every strategy', async () => {
  const { ctx, page, errors } = await open();
  await page.waitForSelector('.decision .pill', { timeout: 60000 });
  const text = await decision(page);
  assert.match(text, /^(BUY|SELL|HOLD|WAIT)/);
  const names = await page.$$eval('.table tbody tr td:first-child', (tds) => tds.map((td) => td.textContent.trim()));
  for (const n of ['My plan', 'Plan + confluence', 'Confluence allocator', 'Buy & hold']) assert.ok(names.some((x) => x.includes(n)), `missing ${n}`);
  // the plan's three historical sells at 4,000 appear in the trade list
  const trades = await page.$$eval('.item .title', (els) => els.map((e) => e.textContent));
  assert.ok(trades.filter((t) => /4,000/.test(t)).length >= 3, `expected 3 sells at 4,000, got ${trades.join(' | ')}`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('live candles extend the simulation (history + live combined)', async () => {
  const { ctx, page, sockets, errors } = await open();
  await page.waitForSelector('.decision .pill', { timeout: 60000 });
  await page.waitForTimeout(800);
  assert.ok(sockets.length >= 1, 'app opened a WebSocket');
  const before = await decision(page);
  const send = (k) => sockets[0].send(JSON.stringify({ stream: 'ethusdt@kline_1d', data: { e: 'kline', s: 'ETHUSDT', k } }));
  // ETH collapses into the buy zone on the next daily candle
  const t = Date.UTC(2026, 10, 1);
  send({ t, T: t + DAY - 1, s: 'ETHUSDT', i: '1d', o: '2505', h: '2510', l: '1580', c: '1650', v: '1000', x: true });
  await page.waitForFunction((b) => document.querySelector('.decision')?.textContent.replace(/\s+/g, ' ') !== b, before, { timeout: 30000 });
  const after1 = await decision(page);
  assert.match(after1, /^BUY/, after1);
  assert.match(after1, /buy zone/i);
  // then rallies through the target
  send({ t: t + DAY, T: t + 2 * DAY - 1, s: 'ETHUSDT', i: '1d', o: '1650', h: '4300', l: '1640', c: '4200', v: '1000', x: true });
  await page.waitForFunction((b) => document.querySelector('.decision')?.textContent.replace(/\s+/g, ' ') !== b, after1, { timeout: 30000 });
  const after2 = await decision(page);
  assert.match(after2, /^(SELL|WAIT|HOLD)/, after2);
  assert.doesNotMatch(after2, /^BUY/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('changing the plan in Settings re-runs the simulation', async () => {
  const { ctx, page } = await open();
  await page.waitForSelector('.decision .pill', { timeout: 60000 });
  await page.click('.tab:has-text("Settings")');
  // the fixture's last daily close is 2,255.66: a 2,200-2,300 zone puts price inside it
  await page.fill('#zl', '2200');
  await page.fill('#zh', '2300');
  await page.click('button:has-text("Apply settings")');
  await page.waitForSelector('.banner.info');
  await page.click('.tab:has-text("ETH")');
  await page.waitForFunction(() => /2,200-2,300/.test(document.querySelector('.decision')?.textContent ?? ''), null, { timeout: 30000 });
  assert.match(await decision(page), /^BUY/);
  // and a zone above the price makes the plan wait
  await page.click('.tab:has-text("Settings")');
  await page.fill('#zl', '2400');
  await page.fill('#zh', '2600');
  await page.click('button:has-text("Apply settings")');
  await page.click('.tab:has-text("ETH")');
  // price below the zone also counts as a buy
  await page.waitForFunction(() => /below your buy zone/.test(document.querySelector('.decision')?.textContent ?? ''), null, { timeout: 30000 });
  assert.match(await decision(page), /^BUY/);
  // invalid input is rejected with a message, settings unchanged
  await page.click('.tab:has-text("Settings")');
  await page.fill('#zl', '3000');
  await page.fill('#zh', '2000');
  await page.click('button:has-text("Apply settings")');
  assert.match(await page.textContent('.errors'), /low price below the high/);
  await ctx.close();
});

test('custom timeframes are validated', async () => {
  const { ctx, page } = await open();
  await page.click('.tab:has-text("Settings")');
  await page.fill('#tfs-swing', '2h, 90m, 1w');
  await page.click('button:has-text("Apply settings")');
  assert.match(await page.textContent('.errors'), /90m cannot be built from 1h/);
  await page.fill('#tfs-swing', '2h, 3h, 5h, 1d, 2d, 1w');
  await page.click('button:has-text("Apply settings")');
  await page.waitForSelector('.banner.info');
  await page.click('.tab:has-text("ETH")');
  await page.click('.seg button:has-text("Swing")');
  await page.waitForSelector('.matrix', { timeout: 60000 });
  const tfs = await page.$$eval('.matrix td.tf', (tds) => tds.map((t) => t.textContent.replace('✱', '').trim()));
  assert.deepEqual(tfs, ['1h', '2h', '3h', '5h', '1d', '2d', '1w']);
  await ctx.close();
});

test('every trading style renders and its edge filter explains itself', async () => {
  const { ctx, page, errors } = await open();
  await page.waitForSelector('.decision .pill', { timeout: 60000 });
  for (const m of ['Swing', 'Day trade', 'Scalp']) {
    await page.click(`.seg button:has-text("${m}")`);
    await page.waitForFunction(() => document.querySelector('.decision .pill') && document.querySelector('.kv'), null, { timeout: 60000 });
    await page.waitForSelector('text=Trade setup and edge check');
    const names = await page.$$eval('.table tbody tr td:first-child', (tds) => tds.map((td) => td.textContent.trim()));
    assert.ok(names.some((n) => n.includes('Confluence trader')), `${m}: ${names}`);
    assert.ok(names.some((n) => n.includes('no edge filter')), `${m}: ${names}`);
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('falls back to REST polling when WebSockets cannot connect', async () => {
  const { ctx, page } = await open({ ws: 'fail' });
  await page.waitForSelector('.decision .pill', { timeout: 60000 });
  await page.clock.runFor(20_000);
  await page.waitForFunction(() => /Polling/.test(document.querySelector('[data-testid=feed]')?.textContent ?? ''), null, { timeout: 20000 });
  await ctx.close();
});

test('shows a clear error when Binance is not reachable from the network', async () => {
  const rest = async () => ({ status: 451, body: JSON.stringify({ code: 0, msg: "Service unavailable from a restricted location" }) });
  const { ctx, page } = await open({ rest });
  await page.waitForSelector('.banner.error', { timeout: 60000 });
  assert.match(await page.textContent('.banner.error'), /not available from your network location/);
  assert.ok(await page.isVisible('button:has-text("Try again")'));
  await ctx.close();
});

test('stream subscriptions are batched (Binance allows 5 messages a second)', async () => {
  const { ctx, page, messages } = await open();
  await page.waitForSelector('.decision .pill', { timeout: 60000 });
  await page.click('.tab:has-text("Coins")');
  await page.waitForTimeout(3000);
  const subs = messages.filter((m) => m.msg.method === 'SUBSCRIBE');
  assert.ok(subs.length >= 1);
  const tickers = subs.flatMap((m) => m.msg.params).filter((p) => /@miniticker$/i.test(p));
  assert.ok(tickers.length >= 10, `subscribed ${tickers.length} tickers`);
  for (const m of messages) {
    const inWindow = messages.filter((x) => x.at >= m.at && x.at < m.at + 1000).length;
    assert.ok(inWindow <= 5, `${inWindow} messages within one second`);
  }
  await ctx.close();
});

test('fits small phones without sideways scrolling, in every tab', async () => {
  for (const viewport of [{ width: 320, height: 640 }, { width: 375, height: 667 }]) {
    const { ctx, page } = await open({ viewport });
    await page.waitForSelector('.decision .pill', { timeout: 60000 });
    for (const tab of ['ETH', 'Coins', 'Projection', 'Settings']) {
      await page.click(`.tab:has-text("${tab}")`);
      await page.waitForTimeout(tab === 'Projection' ? 4000 : 800);
      const w = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(w <= viewport.width, `${tab} at ${viewport.width}px scrolls sideways (${w}px)`);
    }
    await ctx.close();
  }
});

test('projection screen simulates the plan forward', async () => {
  const { ctx, page, errors } = await open();
  await page.click('.tab:has-text("Projection")');
  await page.waitForSelector('.probs', { timeout: 90000 });
  const probs = await page.$$eval('.prob strong', (els) => els.map((e) => parseFloat(e.textContent)));
  assert.equal(probs.length, 5);
  for (let k = 1; k < probs.length; k++) assert.ok(probs[k] >= probs[k - 1], `probabilities must not fall with time: ${probs}`);
  await page.click('.seg button:has-text("No trend")');
  await page.waitForTimeout(3000);
  assert.match(await page.textContent('.card'), /average trend is removed/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('money is in Philippine pesos by default, at each day\'s exchange rate', async () => {
  const { ctx, page, errors, fxCalls } = await open();
  await page.waitForSelector('.decision .pill', { timeout: 60000 });
  assert.ok(fxCalls.some((u) => u.includes('frankfurter.dev/v1/2017-08-01..?base=USD&symbols=PHP')), 'loaded the USD/PHP history');
  // live ETH price shown in pesos, with the Binance USDT price underneath
  assert.match(await page.textContent('.pricehead .px'), /₱/);
  assert.match(await page.textContent('.pricehead'), /on Binance/);
  // plan card: cash and value in pesos; zone and target stay ETH prices in dollars
  const plan = await page.textContent('section.card:has(h2:text("My plan"))');
  assert.match(plan, /Cash waiting₱[\d,]+/);
  assert.match(plan, /Plan value₱[\d,]+/);
  assert.match(plan, /Zone \$1,500-1,700/);
  assert.match(plan, /buy ₱25,000 every 7 days/);
  assert.match(await page.textContent('.footer-note'), /USD to PHP reference rate/);
  await page.click('.tab:has-text("Settings")');
  assert.equal(await page.inputValue('#cash'), '500000');
  assert.match(await page.textContent('label[for=cash]'), /₱/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('switching to US dollars converts the amounts and the display', async () => {
  const { ctx, page } = await open();
  await page.waitForSelector('.decision .pill', { timeout: 60000 });
  await page.click('.tab:has-text("Settings")');
  await page.click('.seg button:has-text("US dollar")');
  await page.waitForFunction(() => document.querySelector('#cash')?.value !== '500000', null, { timeout: 15000 });
  const cash = Number(await page.inputValue('#cash'));
  // the fixture's latest rate is 63.777 PHP per USD
  assert.ok(Math.abs(cash - 500000 / 63.777) < 100, `converted capital ${cash}`);
  assert.match(await page.textContent('label[for=cash]'), /\$/);
  await page.click('button:has-text("Apply settings")');
  await page.click('.tab:has-text("ETH")');
  await page.waitForFunction(() => /Cash waiting\$/.test(document.querySelector('.kv')?.textContent ?? ''), null, { timeout: 30000 });
  assert.doesNotMatch(await page.textContent('.pricehead .px'), /₱/);
  await ctx.close();
});

test('if exchange rates cannot load, it says so instead of showing wrong amounts', async () => {
  const { ctx, page } = await open({ fx: 'fail' });
  await page.waitForSelector('.banner.error', { timeout: 60000 });
  assert.match(await page.textContent('.banner.error'), /exchange rate/);
  assert.equal(await page.$('.decision'), null);
  await ctx.close();
});

test('account tab: only in the iPhone app when there is no native bridge', async () => {
  const { ctx, page } = await open();
  await page.click('.tab:has-text("Account")');
  assert.match(await page.textContent('main'), /only in the iPhone app/);
  await ctx.close();
});

test('real account: connect key, see balances and key warnings; secret never stored by the page', async () => {
  const { ctx, page } = await open({ bridge: true });
  await page.click('.tab:has-text("Account")');
  await page.fill('#api-key', 'k'.repeat(64));
  await page.fill('#api-secret', 's'.repeat(64));
  await page.click('button:has-text("Save and connect")');
  await page.waitForSelector('text=Balances');
  const main = await page.textContent('main');
  assert.match(main, /can withdraw funds/);
  assert.match(main, /Bought 0.1 ETH/);
  assert.match(main, /₱/);
  const stored = await page.evaluate(() => JSON.stringify(localStorage) + document.cookie);
  assert.doesNotMatch(stored, /ssssssssss/);
  await ctx.close();
});

test('suggested order needs check and the user\'s tap; nothing is sent automatically', async () => {
  const settings = { plan: { zoneLow: 2200, zoneHigh: 2300, buyBelowZone: false, buyEveryDays: 7, buyAmount: 25000, takeProfit: [{ price: 4000, fraction: 1 }], repeat: true } };
  const { ctx, page } = await open({ bridge: true, settings });
  await page.evaluate(() => window.__bridgeCalls.length);
  await page.click('.tab:has-text("Account")');
  await page.fill('#api-key', 'k'.repeat(64));
  await page.fill('#api-secret', 's'.repeat(64));
  await page.click('button:has-text("Save and connect")');
  await page.waitForSelector('text=Balances');
  await page.click('.tab:has-text("ETH")');
  await page.waitForSelector('button:has-text("Review suggested order")', { timeout: 60000 });
  // lock while most of the market is bullish
  await page.evaluate(() => {
    const c = window.__confluence;
    const v = c.views.get('ETHUSDT|long');
    v.snapshot = { ...v.snapshot, D: 0.5, A: 0.95, B: 0.02, H: 0.6, votes: { bull: 90, bear: 5, neutral: 9 } };
    c.emit();
  });
  assert.ok(await page.isDisabled('button:has-text("Review suggested order")'));
  assert.ok(await page.isDisabled('button.qbuy >> nth=0'));
  assert.match(await page.textContent('[data-testid=buy-lock]'), /Buy unlocks in a converged bearish moment: .*bearish/);
  await forceConverge(page, 'BUY');
  await page.waitForFunction(() => !document.querySelector('button.btn.primary:disabled'));
  const ops = () => page.evaluate(() => window.__bridgeCalls.map((m) => m.op));
  assert.ok(!(await ops()).includes('placeOrder'));
  await page.click('button:has-text("Review suggested order")');
  await page.waitForSelector('[role=dialog]');
  await page.waitForFunction(() => Number(document.querySelector('#t-amount')?.value) > 0);
  // ₱25,000 at the fixture's rate on 2026-10-30 (about ₱63.8 per $1) is about 392 USDT
  const amt = Number(await page.inputValue('#t-amount'));
  assert.ok(amt > 380 && amt < 400, `suggested ${amt}`);
  assert.ok(await page.isDisabled('button:has-text("2. Place order")'));
  await page.click('button:has-text("1. Check with Binance")');
  await page.waitForSelector('text=accepted this order in a test');
  assert.deepEqual((await ops()).filter((o) => o.endsWith('Order')), ['testOrder']);
  await page.click('button:has-text("2. Place order")');
  await page.waitForSelector('text=Order 42 filled');
  const calls = await page.evaluate(() => window.__bridgeCalls.filter((m) => m.op === 'placeOrder'));
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0].args).sort(), ['quoteOrderQty', 'side', 'symbol', 'type']);
  assert.equal(calls[0].args.side, 'BUY');
  await ctx.close();
});

test('real-time suggestion appears when a live candle flips the decision', async () => {
  const { ctx, page, sockets } = await open();
  await page.waitForSelector('.decision .pill', { timeout: 60000 });
  await page.waitForTimeout(800);
  const t = Date.UTC(2026, 10, 1);
  sockets[0].send(JSON.stringify({ stream: 'ethusdt@kline_1d', data: { e: 'kline', s: 'ETHUSDT', k: { t, T: t + DAY - 1, s: 'ETHUSDT', i: '1d', o: '2505', h: '2510', l: '1580', c: '1650', v: '1000', x: true } } }));
  await page.waitForSelector('[role=status]:has-text("BUY ETH")', { timeout: 30000 });
  await page.click('button:has-text("Dismiss")');
  assert.equal(await page.$('[role=status]:has-text("BUY ETH")'), null);
  await ctx.close();
});

test('preset buy and sell buttons: check, then native confirm; endpoint buttons are read-only', async () => {
  const { ctx, page } = await open({ bridge: true });
  await page.click('.tab:has-text("Account")');
  await page.fill('#api-key', 'k'.repeat(64));
  await page.fill('#api-secret', 's'.repeat(64));
  await page.click('button:has-text("Save and connect")');
  await page.waitForSelector('button.qbuy:has-text("₱10,000")');
  const calls = () => page.evaluate(() => window.__bridgeCalls.filter((m) => ['testOrder','placeOrder','read','cancelAll','placeOco','ethStake','ethRedeem'].includes(m.op) && !['withdrawAddresses', 'coinConfig'].includes(m.args?.endpoint)));
  assert.equal((await calls()).length, 0);
  assert.ok(await page.isDisabled('button.qbuy:has-text("₱10,000")'));
  await page.click('.tab:has-text("ETH")');
  await page.waitForSelector('.decision .pill', { timeout: 60000 });
  await page.click('.tab:has-text("Account")');
  await forceConverge(page, 'BUY');
  await page.waitForSelector('button.qbuy:has-text("₱10,000"):not([disabled])');
  assert.ok(await page.isDisabled('button.qsell:has-text("50%")'));
  await page.click('button.qbuy:has-text("₱10,000")');
  await page.waitForSelector('text=Order 42 filled');
  let c = await calls();
  assert.deepEqual(c.map((m) => m.op), ['testOrder', 'placeOrder']);
  const usdt = Number(c[1].args.quoteOrderQty);
  assert.ok(usdt > 150 && usdt < 165, `₱10,000 became ${usdt} USDT`);
  await forceConverge(page, 'SELL');
  await page.waitForSelector('button.qsell:has-text("50%"):not([disabled])');
  await page.click('button.qsell:has-text("50%")');
  await page.waitForFunction(() => window.__bridgeCalls.filter((m) => m.op === 'placeOrder').length === 2);
  c = await calls();
  assert.deepEqual(c[3].args, { symbol: 'ETHUSDT', side: 'SELL', type: 'MARKET', quantity: '0.1500' });
  await page.click('button.chipbtn:has-text("ETH order history")');
  await page.waitForSelector('[data-testid=endpoint-table]');
  assert.match(await page.textContent('[data-testid=endpoint-table]'), /FILLED/);
  const ops = (await calls()).map((m) => m.op);
  assert.equal(ops.filter((o) => o === 'placeOrder').length, 2);
  assert.ok(ops.includes('read'));
  await ctx.close();
});

test('withdrawal: checked against network rules, sent only on the button, with the exact fields', async () => {
  const { ctx, page } = await open({ bridge: true });
  await page.click('.tab:has-text("Account")');
  await page.fill('#api-key', 'k'.repeat(64));
  await page.fill('#api-secret', 's'.repeat(64));
  await page.click('button:has-text("Save and connect")');
  await page.waitForSelector('#w-coin');
  // Simple Earn positions (LDBNB) are not offered for withdrawal
  await page.waitForSelector('#w-coin optgroup[label="All Binance coins"]', { state: 'attached' });
  assert.deepEqual(await page.$$eval('#w-coin optgroup[label="You hold"] option', (os) => os.map((o) => o.value)), ['USDT', 'ETH', 'WBETH']);
  // coins you don't hold are listed too (from Binance's coin config)
  assert.deepEqual(await page.$$eval('#w-coin optgroup[label="All Binance coins"] option', (os) => os.map((o) => o.value)), ['BTC']);
  assert.match(await page.textContent('main'), /BNB in Simple Earn can't be withdrawn directly/);
  assert.match(await page.textContent('main'), /BNB \(Simple Earn\)/);
  // network and memo fields are visible from the start
  assert.ok(await page.isVisible('#w-net'));
  assert.ok(await page.isVisible('#w-tag'));
  assert.ok(await page.isVisible('#w-addr'));
  await page.selectOption('#w-coin', 'ETH');
  await page.waitForSelector('#w-net [role=radio][aria-checked=true][data-network=ETH]');
  // network is a tap-to-choose list from Binance only, nothing typed
  assert.deepEqual(await page.$$eval('#w-net [role=radio]', (os) => os.map((o) => o.dataset.network)), ['ETH']);
  assert.equal(await page.$('#w-net input'), null);
  await page.waitForSelector('#w-net');
  // saved addresses come from Binance's address book, only for networks this coin supports
  await page.waitForSelector('[data-testid=saved-addresses] .netrow');
  assert.equal(await page.$$eval('[data-testid=saved-addresses] .netrow', (r) => r.length), 1);
  await page.click('[data-testid=saved-addresses] .netrow:has-text("Ledger")');
  assert.equal(await page.inputValue('#w-addr'), '0x' + 'c'.repeat(40));
  await page.fill('#w-addr', '0x123');
  await page.fill('#w-amt', '0.1');
  assert.match(await page.textContent('.errors'), /not a valid Ethereum/);
  assert.ok(await page.isDisabled('button:has-text("Withdraw…")'));
  await page.fill('#w-addr', '0x' + 'b'.repeat(40));
  await page.fill('#w-amt', '0.5');
  assert.match(await page.textContent('.errors'), /You have 0.3 free/);
  await page.fill('#w-amt', '0.1');
  const sent = () => page.evaluate(() => window.__bridgeCalls.filter((m) => m.op === 'withdraw'));
  assert.equal((await sent()).length, 0);
  await page.click('button:has-text("Withdraw…")');
  await page.waitForSelector('text=Withdrawal submitted');
  assert.deepEqual((await sent()).map((m) => m.args), [{ coin: 'ETH', network: 'ETH', address: '0x' + 'b'.repeat(40), amount: '0.10000000' }]);
  await ctx.close();
});

test('WBETH sells instantly on the spot pair after a test order', async () => {
  const { ctx, page } = await open({ bridge: true });
  await page.click('.tab:has-text("Account")');
  await page.fill('#api-key', 'k'.repeat(64));
  await page.fill('#api-secret', 's'.repeat(64));
  await page.click('button:has-text("Save and connect")');
  await page.waitForSelector('[data-testid=wbeth-eth]:not([disabled])');
  await page.click('[data-testid=wbeth-eth]');
  await page.waitForSelector('text=WBETH sold for ETH');
  const c = await page.evaluate(() => window.__bridgeCalls.filter((m) => m.op === 'testOrder' || m.op === 'placeOrder'));
  assert.deepEqual(c.map((m) => m.op), ['testOrder', 'placeOrder']);
  assert.deepEqual(c[1].args, { symbol: 'WBETHETH', side: 'SELL', type: 'MARKET', quantity: '0.2000' });
  await ctx.close();
});

test('world news vs prices: headlines scored and compared with index moves', async () => {
  const { ctx, page } = await open({ bridge: true });
  await page.waitForSelector('[data-testid=news-card] .pill', { timeout: 15000 });
  const card = await page.textContent('[data-testid=news-card]');
  assert.match(card, /Converging|Diverging|Unclear/);
  assert.match(card, /S&P 500/);
  assert.match(card, /headlines from Yahoo Finance/);
  // every horizon, and the combined score that feeds the decision and the gate
  const rows = await page.$$eval('[data-testid=news-horizons] tbody tr td:first-child', (t) => t.map((x) => x.textContent));
  assert.deepEqual(rows, ['1h', '4h', '1d', '3d', '1w']);
  assert.match(await page.textContent('[data-testid=news-score]'), /bearish/);
  assert.match(await page.textContent('main'), /World news is bearish/);
  const calls = await page.evaluate(() => window.__bridgeCalls.filter((c) => c.op === 'fetchText').map((c) => c.args.url));
  assert.ok(calls.length >= 4);
  assert.ok(calls.every((u) => u.startsWith('https://')));
  await ctx.close();
});

test('world news: browser without the app explains it needs the iPhone app', async () => {
  const { ctx, page } = await open();
  await page.waitForSelector('[data-testid=news-card] .note');
  assert.match(await page.textContent('[data-testid=news-card]'), /iPhone app/);
  assert.match(await page.textContent('main'), /World news: not counted/);
  await ctx.close();
});

test('world news: a failed refresh stops counting old news', async () => {
  const { ctx, page } = await open({ bridge: true });
  await page.waitForSelector('[data-testid=news-score]', { timeout: 15000 });
  assert.match(await page.textContent('main'), /World news is bearish/);
  await page.evaluate(async () => {
    const h = window.webkit.messageHandlers.binance;
    const orig = h.postMessage;
    h.postMessage = (m) => (m.op === 'fetchText' ? Promise.reject(new Error('offline')) : orig(m));
    await window.__confluence.loadNews();
  });
  await page.waitForSelector('text=World news: not counted');
  assert.equal(await page.evaluate(() => window.__confluence.newsScore), null);
  await ctx.close();
});
