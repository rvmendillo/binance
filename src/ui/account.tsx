import { useEffect, useState } from 'preact/hooks';
import { addressesFor, buildOrder, checkWithdraw, parseSavedAddresses, type SavedAddress, convergence, floorToStep, parseNetworks, suggestOrder, type WithdrawNetwork, type Convergence, type OrderParams, type Suggestion, type SymbolRules } from '../data/account.ts';
import { MODES } from '../engine/presets.ts';
import type { ModeView } from '../worker/viewModel.ts';
import { Segmented } from './components.tsx';
import type { Controller } from './controller.ts';
import { baseSymbol, fmtAgo, fmtDate, fmtMoney, fmtQty, fmtUsdt } from './format.ts';

/** Simple Earn flexible positions show in Spot balances as LD + coin (LDBNB, LDUSDT). */
export const isEarnAsset = (a: string) => /^LD[A-Z0-9]{2,}$/.test(a);

/** Whether every algorithm and timeframe agree, for a view's latest candle. */
export function gateFor(view: ModeView | undefined, news: number | null = null): Convergence {
  if (!view) return { buy: false, sell: false, buyWhy: 'analysis still loading', sellWhy: 'analysis still loading' };
  const s = view.snapshot;
  return convergence({ action: view.decision.action, D: s.D, A: s.A, B: s.B, H: s.H, votes: s.votes, news });
}

/** The app's decision turned into a suggested order for the real account, or null. */
export function suggestFor(c: Controller, view: ModeView): Suggestion | null {
  const info = c.account.info;
  if (!info) return null;
  const base = baseSymbol(view.symbol);
  const free = (a: string) => info.balances.find((b) => b.asset === a)?.free ?? 0;
  const price = c.tickers.get(view.symbol)?.price ?? view.price;
  const common = { symbol: view.symbol, action: view.decision.action, mode: view.mode, freeBase: free(base), freeQuote: free('USDT'), price };
  if (view.mode === 'long' && view.isEth) return suggestOrder({ ...common, planBuyUsdt: c.settings.plan.buyAmount / view.fxNow });
  if (view.mode === 'long') return suggestOrder({ ...common, targetShare: view.allocator?.target ?? undefined });
  const sig = view.signal;
  if (!sig || !(sig.costR > 0)) return null;
  const stopPct = (2 * c.settings.feeRate + 2 * c.settings.slippage) / sig.costR;
  return suggestOrder({ ...common, tradeShare: Math.min(1, c.settings.trader.riskPerTrade / stopPct) });
}

/** "Review order" under a BUY/SELL decision. Opens the ticket; never sends anything. */
export function SuggestButton(props: { c: Controller; view: ModeView }) {
  const { c, view } = props;
  if (!c.bridge || !c.account.connected || (view.decision.action !== 'BUY' && view.decision.action !== 'SELL')) return null;
  const s = suggestFor(c, view);
  const g = gateFor(view, c.newsScore);
  const open = view.decision.action === 'BUY' ? g.buy : g.sell;
  return (
    <div class="row wrap" style={{ marginTop: '10px' }}>
      <button class="btn primary" type="button" disabled={!s || !open} onClick={() => s && open && c.openTicket(s)}>
        Review suggested order
      </button>
      {!open && <span class="tiny muted">Locked until all analysis agrees: {view.decision.action === 'BUY' ? g.buyWhy : g.sellWhy}.</span>}
      {g.newsNote && <span class="tiny muted">{g.newsNote}</span>}
      {open && !s && <span class="tiny muted">Not enough free balance for a suggestion.</span>}
    </div>
  );
}

/** Real-time suggestions from live candles. Tapping one opens the ticket for review. */
export function AlertsBar(props: { c: Controller }) {
  const { c } = props;
  if (!c.alerts.length) return null;
  return (
    <div class="stack" style={{ gap: '8px', marginBottom: '10px' }} aria-live="assertive">
      {c.alerts.map((a) => {
        const view = c.view(a.symbol, a.mode);
        const g = gateFor(view, c.newsScore);
        const s = view && (a.action === 'BUY' ? g.buy : g.sell) ? suggestFor(c, view) : null;
        return (
          <div class={`banner ${a.action === 'BUY' ? 'info' : 'error'}`} role="status">
            <div class="row between">
              <strong>
                {a.action} {baseSymbol(a.symbol)} · {MODES[a.mode].label}
              </strong>
              <span class="tiny muted">{fmtAgo(a.time)}</span>
            </div>
            <div class="small">{a.headline}</div>
            <div class="row wrap" style={{ marginTop: '6px' }}>
              {s && (
                <button class="btn primary" type="button" onClick={() => c.openTicket(s)}>
                  Review order
                </button>
              )}
              <button class="btn ghost" type="button" onClick={() => c.dismissAlert(a.id)}>
                Dismiss
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Order ticket: edit, check with Binance (no order), then place behind the native confirmation. */
export function OrderTicket(props: { c: Controller }) {
  const { c } = props;
  const t = c.ticket;
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY');
  const [type, setType] = useState<'MARKET' | 'LIMIT'>('MARKET');
  const [amount, setAmount] = useState('');
  const [price, setPrice] = useState('');
  const [rules, setRules] = useState<SymbolRules | null>(null);
  const [checked, setChecked] = useState<OrderParams | null>(null);
  const [msg, setMsg] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!t) return;
    setSide(t.side);
    setType(t.type);
    setAmount(String(t.amount));
    setPrice('');
    setChecked(null);
    setMsg(null);
    c.symbolRules(t.symbol).then(setRules, (e: Error) => setMsg({ kind: 'error', text: e.message }));
  }, [t]);
  if (!t) return null;
  const info = c.account.info;
  const freeOf = (a: string) => info?.balances.find((b) => b.asset === a)?.free ?? 0;
  const last = c.tickers.get(t.symbol)?.price ?? 0;
  const base = baseSymbol(t.symbol);
  const draft = { symbol: t.symbol, side, type, amount: Number(amount), price: Number(price) || undefined };
  const built = rules ? buildOrder(draft, rules, last, { base: freeOf(base), quote: freeOf('USDT') }) : null;
  const rate = c.currentRate();
  const edit = (f: () => void) => {
    f();
    setChecked(null);
    setMsg(null);
  };
  const check = async () => {
    if (!built?.params) return;
    setBusy(true);
    try {
      await c.testOrder({ ...built.params });
      setChecked(built.params);
      setMsg({ kind: 'info', text: 'Binance accepted this order in a test. Nothing was placed.' });
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  };
  const place = async () => {
    if (!checked) return;
    setBusy(true);
    try {
      const r = await c.placeOrder({ ...checked });
      setMsg({ kind: 'info', text: `Order ${r.orderId} ${r.status.toLowerCase()}: ${r.executedQty} ${base} for ${Number(r.cummulativeQuoteQty).toFixed(2)} USDT.` });
      setChecked(null);
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  };
  const amountLabel = side === 'BUY' && type === 'MARKET' ? 'USDT to spend' : `${base} quantity`;
  return (
    <div class="sheet" role="dialog" aria-modal="true" aria-label="Order ticket">
      <div class="sheet-card stack">
        <div class="row between">
          <h3 style={{ margin: 0 }}>
            {base} order <span class="tiny muted">real account</span>
          </h3>
          <button class="btn ghost" type="button" onClick={() => c.openTicket(null)}>
            Close
          </button>
        </div>
        <div class="note">{t.why} Suggestion only. Nothing is sent until you check it and then confirm in the iPhone dialog.</div>
        <Segmented label="Side" value={side} onChange={(v) => edit(() => setSide(v))} options={[{ id: 'BUY', label: 'Buy' }, { id: 'SELL', label: 'Sell' }]} />
        <Segmented label="Order type" value={type} onChange={(v) => edit(() => setType(v))} options={[{ id: 'MARKET', label: 'Market' }, { id: 'LIMIT', label: 'Limit' }]} />
        <div class="field">
          <label for="t-amount">{amountLabel}</label>
          <input id="t-amount" type="text" inputMode="decimal" value={amount} onInput={(e) => edit(() => setAmount((e.target as HTMLInputElement).value))} />
          <div class="hint">
            Free: {fmtQty(freeOf(base))} {base} · {freeOf('USDT').toFixed(2)} USDT · last {fmtUsdt(last)}
          </div>
        </div>
        {type === 'LIMIT' && (
          <div class="field">
            <label for="t-price">Limit price (USDT)</label>
            <input id="t-price" type="text" inputMode="decimal" value={price} onInput={(e) => edit(() => setPrice((e.target as HTMLInputElement).value))} />
          </div>
        )}
        {built && built.notional > 0 && (
          <div class="small">
            About {built.notional.toFixed(2)} USDT{Number.isFinite(rate) && c.settings.currency !== 'USD' ? ` (${fmtMoney(built.notional * rate, c.settings.currency)})` : ''}, fee about{' '}
            {(built.notional * c.settings.feeRate).toFixed(2)} USDT.
          </div>
        )}
        {built?.errors.length ? (
          <ul class="errors">
            {built.errors.map((e) => (
              <li>{e}</li>
            ))}
          </ul>
        ) : null}
        {msg && <div class={`banner ${msg.kind}`}>{msg.text}</div>}
        <div class="row wrap">
          <button class="btn" type="button" disabled={busy || !built?.params} onClick={check}>
            1. Check with Binance
          </button>
          <button class="btn primary" type="button" disabled={busy || !checked} onClick={place}>
            2. Place order…
          </button>
        </div>
        <div class="tiny faint">Stops and targets are not placed for you. Set them yourself if you want them.</div>
      </div>
    </div>
  );
}

export function AccountScreen(props: { c: Controller }) {
  const { c } = props;
  const a = c.account;
  const [key, setKey] = useState('');
  const [secret, setSecret] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void c.refreshAccount();
    c.ensureFx().catch(() => {}); // peso values; USDT shown until rates arrive
  }, []);
  const cur = c.settings.currency;
  const rate = c.currentRate();
  if (!c.bridge) {
    return (
      <div class="stack">
        <div class="pricehead">
          <div>
            <div class="sym">ACCOUNT</div>
            <div style={{ fontSize: '22px', fontWeight: 700 }}>Your Binance account</div>
          </div>
        </div>
        <div class="card note">Your real account works only in the iPhone app, where the API key is kept in the iOS Keychain. This browser version is simulation only.</div>
      </div>
    );
  }
  const coinOf = (asset: string) => (isEarnAsset(asset) ? asset.slice(2) : asset);
  const valueUsdt = (asset: string, qty: number) => (coinOf(asset) === 'USDT' ? qty : (c.tickers.get(`${coinOf(asset)}USDT`)?.price ?? Number.NaN) * qty);
  const assets = [...new Set(a.info?.balances.map((b) => coinOf(b.asset)).filter((x) => x !== 'USDT') ?? [])];
  return (
    <div class="stack">
      <TickerWatch c={c} symbols={assets.map((x) => `${x}USDT`)} />
      <div class="pricehead">
        <div>
          <div class="sym">ACCOUNT</div>
          <div style={{ fontSize: '22px', fontWeight: 700 }}>Your Binance account</div>
        </div>
        {a.connected && (
          <button class="btn" type="button" disabled={a.loading} onClick={() => void c.refreshAccount()}>
            {a.loading ? 'Loading…' : 'Refresh'}
          </button>
        )}
      </div>
      {a.error && <div class="banner error">{a.error}</div>}
      {!a.connected ? (
        <section class="card">
          <h2>Connect API key</h2>
          <form
            class="form"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setErr(null);
              try {
                await c.saveKeys(key, secret);
                setKey('');
                setSecret('');
              } catch (x) {
                setErr(x instanceof Error ? x.message : String(x));
              }
              setBusy(false);
            }}
          >
            <div class="note">
              Create a new key in Binance (API Management) with reading and spot trading on. Turn on withdrawals only if you will withdraw from the app, and then restrict the key to your IP. Do not reuse the key you pasted in chat. The key is saved in this
              iPhone's Keychain only and never leaves the device except to sign requests to Binance.
            </div>
            <div class="field">
              <label for="api-key">API key</label>
              <input id="api-key" type="text" autoComplete="off" autoCapitalize="off" spellcheck={false} value={key} onInput={(e) => setKey((e.target as HTMLInputElement).value)} />
            </div>
            <div class="field">
              <label for="api-secret">Secret key</label>
              <input id="api-secret" type="password" autoComplete="off" value={secret} onInput={(e) => setSecret((e.target as HTMLInputElement).value)} />
            </div>
            {err && <div class="banner error">{err}</div>}
            <button class="btn primary" type="submit" disabled={busy}>
              {busy ? 'Checking key…' : 'Save and connect'}
            </button>
          </form>
        </section>
      ) : (
        <>
          {a.warnings.map((w) => (
            <div class="banner error">{w}</div>
          ))}
          <section class="card">
            <h2>Balances</h2>
            <div class="list">
              {a.info?.balances.map((b) => {
                const v = valueUsdt(b.asset, b.free + b.locked);
                return (
                  <div class="item">
                    <div class="main">
                      <div class="title">{isEarnAsset(b.asset) ? `${b.asset.slice(2)} (Simple Earn)` : b.asset}</div>
                      <div class="sub">
                        {fmtQty(b.free)} free{b.locked ? ` · ${fmtQty(b.locked)} in orders` : ''}
                      </div>
                    </div>
                    <div class="num" style={{ textAlign: 'right', fontWeight: 650 }}>
                      {Number.isFinite(v) ? (cur !== 'USD' && Number.isFinite(rate) ? fmtMoney(v * rate, cur) : `${v.toFixed(2)} USDT`) : '–'}
                    </div>
                  </div>
                );
              })}
            </div>
            <div class="tiny faint">
              Key {a.apiKey} · updated {a.updated ? fmtAgo(a.updated) : '–'} · trading {a.info?.canTrade ? 'allowed' : 'off'}
            </div>
          </section>
          <QuickTrade c={c} symbol="ETHUSDT" view={c.view('ETHUSDT', c.ui.ethMode)} />
          <section class="card">
            <h2>Open orders</h2>
            {a.openOrders.length === 0 ? (
              <div class="note">No open orders.</div>
            ) : (
              <div class="list">
                {a.openOrders.map((o) => (
                  <div class="item">
                    <div class="main">
                      <div class="title">
                        {o.side} {o.origQty} {baseSymbol(o.symbol)}
                      </div>
                      <div class="sub">
                        {o.type} at {o.price} · filled {o.executedQty}
                      </div>
                    </div>
                    <button class="btn" type="button" onClick={() => c.cancelOrder(o.symbol, o.orderId).catch(() => {})}>
                      Cancel…
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
          <section class="card">
            <h2>Recent ETH trades</h2>
            {a.trades.length === 0 ? (
              <div class="note">No ETHUSDT trades on this account.</div>
            ) : (
              <div class="list">
                {a.trades.slice(0, 20).map((t) => (
                  <div class="item">
                    <div class="main">
                      <div class={`title ${t.isBuyer ? 'buy' : 'sell'}`}>
                        {t.isBuyer ? 'Bought' : 'Sold'} {t.qty} ETH at {fmtUsdt(Number(t.price))}
                      </div>
                      <div class="sub">
                        {fmtDate(t.time, true)} · fee {t.commission} {t.commissionAsset}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
          <AccountActions c={c} />
          <WithdrawCard c={c} />
          <EndpointExplorer c={c} />
          <div class="row wrap">
            <button class="btn" type="button" onClick={() => c.openTicket({ symbol: 'ETHUSDT', side: 'BUY', type: 'MARKET', amount: 0, why: 'Manual order.' })}>
              New ETH order
            </button>
            <button class="btn ghost" type="button" onClick={() => void c.clearKeys()}>
              Disconnect key
            </button>
          </div>
        </>
      )}
      <div class="footer-note">No automatic trading. Orders go out only after you tap Confirm in the iPhone dialog.</div>
    </div>
  );
}

function TickerWatch(props: { c: Controller; symbols: string[] }) {
  useEffect(() => (props.symbols.length ? props.c.watchTickers(props.symbols) : undefined), [props.symbols.join(',')]);
  return null;
}

/**
 * One-tap buy and sell buttons with preset amounts. A tap checks the order with
 * Binance (test order) and then asks for the iPhone confirmation; nothing is sent
 * without that confirmation.
 */
export function QuickTrade(props: { c: Controller; symbol: string; view: ModeView | undefined }) {
  const { c, symbol } = props;
  const g = gateFor(props.view, c.newsScore);
  const [msg, setMsg] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!c.bridge || !c.account.connected) return null;
  const cur = c.settings.currency;
  const rate = c.currentRate();
  const base = baseSymbol(symbol);
  const freeOf = (a: string) => c.account.info?.balances.find((b) => b.asset === a)?.free ?? 0;
  const run = async (side: 'BUY' | 'SELL', preset: number) => {
    setBusy(true);
    setMsg(null);
    try {
      const rules = await c.symbolRules(symbol);
      const last = c.tickers.get(symbol)?.price ?? 0;
      const amount = side === 'BUY' ? preset / (cur === 'USD' ? 1 : rate) : (freeOf(base) * preset) / 100;
      const built = buildOrder({ symbol, side, type: 'MARKET', amount }, rules, last, { base: freeOf(base), quote: freeOf('USDT') });
      if (!(side === 'BUY' ? g.buy : g.sell)) throw new Error('Analysis no longer agrees. Nothing was sent.');
      if (!built.params) throw new Error(built.errors.join(' '));
      await c.testOrder({ ...built.params });
      const r = await c.placeOrder({ ...built.params });
      setMsg({ kind: 'info', text: `Order ${r.orderId} ${r.status.toLowerCase()}: ${r.executedQty} ${base} for ${Number(r.cummulativeQuoteQty).toFixed(2)} USDT.` });
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  };
  const ready = cur === 'USD' || Number.isFinite(rate);
  return (
    <section class="card">
      <h2>Quick trade {base}</h2>
      <div class="stack" style={{ gap: '10px' }}>
        <div class="row wrap">
          {c.settings.buyPresets.map((p) => (
            <button class="btn qbuy" type="button" disabled={busy || !ready || !g.buy} onClick={() => void run('BUY', p)}>
              Buy {fmtMoney(p, cur, true)}
            </button>
          ))}
        </div>
        <div class="row wrap">
          {c.settings.sellPresets.map((p) => (
            <button class="btn qsell" type="button" disabled={busy || freeOf(base) <= 0 || !g.sell} onClick={() => void run('SELL', p)}>
              Sell {p}%
            </button>
          ))}
        </div>
        {!g.buy && <div class="tiny muted" data-testid="buy-lock">Buy unlocks in a converged bearish moment: {g.buyWhy}.</div>}
        {!g.sell && <div class="tiny muted" data-testid="sell-lock">Sell unlocks in a converged bullish moment or at your target: {g.sellWhy}.</div>}
        {msg && <div class={`banner ${msg.kind}`}>{msg.text}</div>}
        <div class="tiny faint">
          Market orders. Each tap is checked with Binance, then you confirm in the iPhone dialog. Change the amounts in Settings.
        </div>
      </div>
    </section>
  );
}

const READS: { label: string; endpoint: string; args?: Record<string, unknown> }[] = [
  { label: 'ETH order history', endpoint: 'allOrders', args: { symbol: 'ETHUSDT', limit: 50 } },
  { label: 'ETH trades', endpoint: 'myTrades', args: { symbol: 'ETHUSDT', limit: 50 } },
  { label: 'My fee rate (ETH)', endpoint: 'commission', args: { symbol: 'ETHUSDT' } },
  { label: 'Trade fees', endpoint: 'tradeFee', args: { symbol: 'ETHUSDT' } },
  { label: 'Order rate limits', endpoint: 'orderRateLimit' },
  { label: 'Account status', endpoint: 'accountStatus' },
  { label: 'API trading status', endpoint: 'tradingStatus' },
  { label: 'All assets (with funding)', endpoint: 'userAssets' },
  { label: 'Funding wallet', endpoint: 'fundingWallet' },
  { label: 'ETH staking account', endpoint: 'ethStakingAccount' },
  { label: 'ETH staking history', endpoint: 'ethStakingHistory', args: { size: 50 } },
  { label: 'ETH staking rewards', endpoint: 'ethRewards', args: { size: 50 } },
  { label: 'WBETH rate history', endpoint: 'wbethRate', args: { size: 30 } },
  { label: 'Simple Earn flexible', endpoint: 'earnFlexible' },
  { label: 'Simple Earn locked', endpoint: 'earnLocked' },
  { label: 'Distributions (rewards, airdrops)', endpoint: 'dividends', args: { limit: 50 } },
  { label: 'Deposit history', endpoint: 'depositHistory', args: { limit: 50 } },
  { label: 'Withdrawal history', endpoint: 'withdrawHistory', args: { limit: 50 } },
  { label: 'Convert history (30 days)', endpoint: 'convertHistory' },
  { label: 'Small balances (dust)', endpoint: 'dustAssets' },
];

/** Rows to show for any Binance response: the first array found, or the object itself. */
export function toRows(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter((x) => x && typeof x === 'object') as Record<string, unknown>[];
  if (data && typeof data === 'object') {
    for (const v of Object.values(data)) if (Array.isArray(v) && v.length && typeof v[0] === 'object') return v as Record<string, unknown>[];
    return [data as Record<string, unknown>];
  }
  return [];
}

const cell = (v: unknown, key: string) => {
  if (typeof v === 'number' && /time$/i.test(key) && v > 1e12) return fmtDate(v, true);
  if (v && typeof v === 'object') return JSON.stringify(v);
  return String(v ?? '');
};

/** Buttons for read-only Binance endpoints, with the answer shown as a table. */
export function EndpointExplorer(props: { c: Controller }) {
  const { c } = props;
  const [active, setActive] = useState<string | null>(null);
  const [rows, setRows] = useState<Record<string, unknown>[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (r: (typeof READS)[number]) => {
    setActive(r.label);
    setBusy(true);
    setErr(null);
    setRows(null);
    try {
      setRows(toRows(await c.readEndpoint(r.endpoint, r.args)));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  };
  const cols = rows ? [...new Set(rows.slice(0, 50).flatMap((r) => Object.keys(r)))].slice(0, 8) : [];
  return (
    <section class="card">
      <h2>More from your account</h2>
      <div class="row wrap" style={{ gap: '6px' }}>
        {READS.map((r) => (
          <button class="btn chipbtn" type="button" aria-pressed={active === r.label} disabled={busy} onClick={() => void run(r)}>
            {r.label}
          </button>
        ))}
      </div>
      {busy && <div class="note" style={{ marginTop: '8px' }}>Loading {active}…</div>}
      {err && <div class="banner error" style={{ marginTop: '8px' }}>{err}</div>}
      {rows && (
        <div style={{ marginTop: '10px' }}>
          {rows.length === 0 ? (
            <div class="note">{active}: nothing to show.</div>
          ) : (
            <div class="scroll-x">
              <table class="table" data-testid="endpoint-table">
                <thead>
                  <tr>
                    {cols.map((k) => (
                      <th>{k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 50).map((r) => (
                    <tr>
                      {cols.map((k) => (
                        <td>{cell(r[k], k)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      <div class="tiny faint" style={{ marginTop: '8px' }}>Read-only.</div>
    </section>
  );
}

/** Account-changing tools: stop + target (OCO), ETH staking, cancel all. Each asks the iPhone first. */
export function AccountActions(props: { c: Controller }) {
  const { c } = props;
  const freeOf = (a: string) => c.account.info?.balances.find((b) => b.asset === a)?.free ?? 0;
  const last = c.tickers.get('ETHUSDT')?.price ?? 0;
  const [qty, setQty] = useState('');
  const [take, setTake] = useState('4000');
  const [stop, setStop] = useState('');
  const [stakeAmt, setStakeAmt] = useState('');
  const [msg, setMsg] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (f: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await f();
      setMsg({ kind: 'info', text: ok });
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  };
  /** Sell WBETH on the WBETHETH or WBETHUSDT spot pair: test order, then the iPhone confirm. */
  const sellWbeth = async (symbol: 'WBETHETH' | 'WBETHUSDT') => {
    const rules = await c.symbolRules(symbol);
    const t = await c.market.client.getJson<{ price: string }>(`/api/v3/ticker/price?symbol=${symbol}`);
    const qty = Number(stakeAmt) > 0 ? Number(stakeAmt) : freeOf('WBETH');
    const built = buildOrder({ symbol, side: 'SELL', type: 'MARKET', amount: qty }, rules, Number(t.price), { base: freeOf('WBETH'), quote: 0 });
    if (!built.params) throw new Error(built.errors.join(' '));
    await c.testOrder({ ...built.params });
    await c.placeOrder({ ...built.params });
  };
  const oco = async () => {
    const rules = await c.symbolRules('ETHUSDT');
    const q = floorToStep(Number(qty) || freeOf('ETH'), rules.stepSize);
    const st = Number(stop) || last * 0.85;
    await c.confirmedAction('placeOco', {
      symbol: 'ETHUSDT',
      quantity: q,
      takeProfit: floorToStep(Number(take), rules.tickSize),
      stopPrice: floorToStep(st, rules.tickSize),
      stopLimit: floorToStep(st * 0.995, rules.tickSize),
    });
  };
  return (
    <section class="card">
      <h2>Protect and stake</h2>
      <div class="form">
        <div class="small" style={{ fontWeight: 650 }}>Stop + target on ETH (one cancels the other)</div>
        <div class="pair">
          <div class="field">
            <label for="oco-qty">ETH quantity</label>
            <input id="oco-qty" type="text" inputMode="decimal" placeholder={String(freeOf('ETH'))} value={qty} onInput={(e) => setQty((e.target as HTMLInputElement).value)} />
          </div>
          <div class="field">
            <label for="oco-take">Sell target ($)</label>
            <input id="oco-take" type="text" inputMode="decimal" value={take} onInput={(e) => setTake((e.target as HTMLInputElement).value)} />
          </div>
        </div>
        <div class="field">
          <label for="oco-stop">Stop price ($)</label>
          <input id="oco-stop" type="text" inputMode="decimal" placeholder={last ? (last * 0.85).toFixed(2) : ''} value={stop} onInput={(e) => setStop((e.target as HTMLInputElement).value)} />
          <div class="hint">Empty = 15% below the current price. Empty quantity = all free ETH.</div>
        </div>
        <button class="btn" type="button" disabled={busy || freeOf('ETH') <= 0} onClick={() => void act(oco, 'Stop and target placed.')}>
          Place stop + target…
        </button>
        <div class="divider" />
        <div class="small" style={{ fontWeight: 650 }}>Binance ETH staking (WBETH)</div>
        <div class="field">
          <label for="stake-amt">Amount</label>
          <input id="stake-amt" type="text" inputMode="decimal" value={stakeAmt} onInput={(e) => setStakeAmt((e.target as HTMLInputElement).value)} />
          <div class="hint">
            Free: {fmtQty(freeOf('ETH'))} ETH · {fmtQty(freeOf('WBETH'))} WBETH
          </div>
        </div>
        <div class="row wrap">
          <button class="btn" type="button" disabled={busy || !(Number(stakeAmt) > 0)} onClick={() => void act(() => c.confirmedAction('ethStake', { amount: stakeAmt }), 'Staked.')}>
            Stake ETH…
          </button>
          <button class="btn" type="button" disabled={busy || !(Number(stakeAmt) > 0)} onClick={() => void act(() => c.confirmedAction('ethRedeem', { amount: stakeAmt }), 'Redeem requested.')}>
            Redeem WBETH (slow)…
          </button>
        </div>
        <div class="row wrap">
          <button class="btn" data-testid="wbeth-eth" type="button" disabled={busy || freeOf('WBETH') <= 0} onClick={() => void act(() => sellWbeth('WBETHETH'), 'WBETH sold for ETH.')}>
            Sell WBETH for ETH now…
          </button>
          <button class="btn" data-testid="wbeth-usdt" type="button" disabled={busy || freeOf('WBETH') <= 0} onClick={() => void act(() => sellWbeth('WBETHUSDT'), 'WBETH sold for USDT.')}>
            Sell WBETH for USDT now…
          </button>
        </div>
        <div class="hint">Instant market sale on Binance spot (amount above, or all free WBETH if empty) instead of the multi-day redeem. The price can be slightly below 1 WBETH's ETH value.</div>
        <div class="divider" />
        <button class="btn ghost" type="button" disabled={busy} onClick={() => void act(() => c.confirmedAction('cancelAll', { symbol: 'ETHUSDT' }), 'All ETH orders cancelled.')}>
          Cancel all ETH orders…
        </button>
        {msg && <div class={`banner ${msg.kind}`}>{msg.text}</div>}
      </div>
    </section>
  );
}

/** Withdraw to an external address. Binance's network rules are checked here; the
 * iPhone then shows the full address and asks for Face ID / passcode. */
export function WithdrawCard(props: { c: Controller }) {
  const { c } = props;
  // LD-prefixed balances (e.g. LDBNB) are Simple Earn positions, not withdrawable coins
  const held = c.account.info?.balances.filter((b) => b.free > 0 && !isEarnAsset(b.asset)).map((b) => b.asset) ?? [];
  // every coin Binance can withdraw, from its coin config (loaded once)
  const [config, setConfig] = useState<unknown>(null);
  useEffect(() => {
    c.readEndpoint('coinConfig').then(setConfig, () => {});
  }, []);
  const allCoins = Array.isArray(config)
    ? (config as { coin?: string; withdrawAllEnable?: boolean }[]).filter((x) => x.coin && x.withdrawAllEnable !== false).map((x) => String(x.coin)).sort()
    : [];
  const others = allCoins.filter((x) => !held.includes(x));
  const earnHeld = c.account.info?.balances.filter((b) => b.free > 0 && isEarnAsset(b.asset)).map((b) => b.asset.slice(2)) ?? [];
  const [coin, setCoin] = useState('');
  const [nets, setNets] = useState<WithdrawNetwork[]>([]);
  const [net, setNet] = useState('');
  const [address, setAddress] = useState('');
  const [tag, setTag] = useState('');
  const [amount, setAmount] = useState('');
  const [msg, setMsg] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [netState, setNetState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const [book, setBook] = useState<SavedAddress[] | null>(null);
  const [bookErr, setBookErr] = useState<string | null>(null);
  useEffect(() => {
    c.readEndpoint('withdrawAddresses').then(
      (r) => setBook(parseSavedAddresses(r)),
      (e: Error) => setBookErr(e.message),
    );
  }, []);
  const saved = book && netState === 'ready' ? addressesFor(book, coin, nets.filter((x) => x.withdrawEnable).map((x) => x.network)) : [];
  const useSaved = (a: SavedAddress) => {
    setNet(a.network);
    setAddress(a.address);
    setTag(a.addressTag);
  };
  const free = c.account.info?.balances.find((b) => b.asset === coin)?.free ?? 0;
  // networks come only from Binance's own list; nothing can be typed in
  const n = netState === 'ready' ? nets.find((x) => x.network === net) : undefined;
  const chk = checkWithdraw({ address, tag, amount: Number(amount) }, n, free);
  const pickCoin = async (x: string) => {
    setCoin(x);
    setNet('');
    setNets([]);
    setMsg(null);
    if (!x) {
      setNetState('idle');
      return;
    }
    setNetState('loading');
    try {
      const list = parseNetworks(config ?? (await c.readEndpoint('coinConfig')), x);
      if (!list.length) throw new Error(`Binance returned no withdrawal networks for ${x}.`);
      setNets(list);
      setNet(list.find((l) => l.withdrawEnable)?.network ?? '');
      setNetState('ready');
    } catch (e) {
      setNetState('failed');
      setMsg({ kind: 'error', text: `Could not load Binance's network list: ${e instanceof Error ? e.message : String(e)}. Withdrawals stay blocked until it loads.` });
    }
  };
  const send = async () => {
    if (!chk.amount || !n) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await c.withdraw({ coin, network: n.network, address: address.trim(), amount: chk.amount, ...(tag.trim() ? { addressTag: tag.trim() } : {}) });
      setMsg({ kind: 'info', text: `Withdrawal submitted (id ${r.id}). Track it under Withdrawal history.` });
      setAmount('');
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  };
  return (
    <section class="card">
      <h2>Withdraw</h2>
      <div class="form">
        <div class="banner error">Withdrawals cannot be undone. A wrong address, network or missing memo loses the funds.</div>
        {earnHeld.length > 0 && (
          <div class="note">
            {earnHeld.join(', ')} in Simple Earn can't be withdrawn directly. Redeem it to your Spot wallet in Binance first, then it appears here.
          </div>
        )}
        <div class="field">
          <label for="w-coin">Coin</label>
          <select id="w-coin" value={coin} onChange={(e) => void pickCoin((e.target as HTMLSelectElement).value)}>
            <option value="">Choose…</option>
            {held.length > 0 && (
              <optgroup label="You hold">
                {held.map((a) => (
                  <option value={a}>{a}</option>
                ))}
              </optgroup>
            )}
            {others.length > 0 && (
              <optgroup label="All Binance coins">
                {others.map((a) => (
                  <option value={a}>{a}</option>
                ))}
              </optgroup>
            )}
          </select>
        </div>
        <div class="field">
          <label for="w-net">Network</label>
          <div id="w-net" class="netlist" role="radiogroup" aria-label="Network">
            {netState !== 'ready' && (
              <div class="note">{netState === 'loading' ? 'Loading Binance networks…' : netState === 'failed' ? 'Network list unavailable.' : 'Choose a coin first.'}</div>
            )}
            {nets.map((x) => (
              <button
                type="button"
                role="radio"
                class="netrow"
                data-network={x.network}
                aria-checked={net === x.network}
                disabled={!x.withdrawEnable}
                onClick={() => setNet(x.network)}
              >
                <span class="netdot" aria-hidden="true" />
                <span class="grow">
                  <strong>{x.name}</strong> <span class="muted">({x.network})</span>
                  <span class="tiny muted" style={{ display: 'block' }}>
                    {x.withdrawEnable ? `Fee ${x.withdrawFee} · min ${x.withdrawMin}${x.sameAddress ? ' · needs memo' : ''}` : 'Withdrawals paused'}
                  </span>
                </span>
              </button>
            ))}
          </div>
          {netState === 'failed' && (
            <button class="btn" type="button" onClick={() => void pickCoin(coin)}>
              Retry loading networks
            </button>
          )}
          <div class="hint">Only Binance's networks for this coin can be chosen. Pick the one your destination address is on.</div>
        </div>
        {coin && netState === 'ready' && (
          <div class="field">
            <label>Saved addresses (from your Binance address book)</label>
            <div class="netlist" data-testid="saved-addresses">
              {saved.map((a) => (
                <button type="button" role="radio" class="netrow" aria-checked={address === a.address && net === a.network} onClick={() => useSaved(a)}>
                  <span class="netdot" aria-hidden="true" />
                  <span class="grow" style={{ minWidth: 0 }}>
                    <strong>{a.name || 'Unnamed'}</strong> <span class="muted">({a.network})</span>
                    <span class="tiny muted mono" style={{ display: 'block', overflowWrap: 'anywhere' }}>
                      {a.address}
                      {a.addressTag ? ` · memo ${a.addressTag}` : ''}
                    </span>
                  </span>
                </button>
              ))}
              {!saved.length && (
                <div class="note">
                  {bookErr ? `Could not load your address book: ${bookErr}` : book ? `No saved ${coin} addresses. Add them in Binance under Wallet > Withdraw > Address Management.` : 'Loading…'}
                </div>
              )}
            </div>
          </div>
        )}
        <div class="field">
          <label for="w-addr">Address</label>
          <input id="w-addr" type="text" autoComplete="off" autoCapitalize="off" spellcheck={false} value={address} onInput={(e) => setAddress((e.target as HTMLInputElement).value)} />
        </div>
        <div class="field">
          <label for="w-tag">Memo / tag {n?.sameAddress ? '(required for this network)' : '(only if the destination gives you one)'}</label>
          <input id="w-tag" type="text" autoComplete="off" autoCapitalize="off" value={tag} onInput={(e) => setTag((e.target as HTMLInputElement).value)} />
        </div>
        {coin && (
          <>
            <div class="field">
              <label for="w-amt">Amount ({coin})</label>
              <div class="row">
                <input id="w-amt" type="text" inputMode="decimal" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} />
                <button class="btn" type="button" onClick={() => setAmount(String(free))}>
                  Max
                </button>
              </div>
              <div class="hint">
                Free {fmtQty(free)} {coin}
                {n ? ` · minimum ${n.withdrawMin} · network fee ${n.withdrawFee} · you receive about ${fmtQty(Math.max(0, Number(chk.amount ?? 0) - n.withdrawFee))}` : ''}
              </div>
            </div>
            {address && amount && chk.errors.length > 0 && (
              <ul class="errors">
                {chk.errors.map((e) => (
                  <li>{e}</li>
                ))}
              </ul>
            )}
            <button class="btn primary" type="button" disabled={busy || !chk.amount} onClick={() => void send()}>
              Withdraw…
            </button>
          </>
        )}
        {msg && <div class={`banner ${msg.kind}`}>{msg.text}</div>}
        <div class="tiny faint">
          Needs a key with withdrawals enabled and restricted to your IP. You confirm the full address on the iPhone, then approve with Face ID or your passcode.
        </div>
      </div>
    </section>
  );
}
