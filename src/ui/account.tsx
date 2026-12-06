import { useEffect, useState } from 'preact/hooks';
import { buildOrder, suggestOrder, type OrderParams, type Suggestion, type SymbolRules } from '../data/account.ts';
import { MODES } from '../engine/presets.ts';
import type { ModeView } from '../worker/viewModel.ts';
import { Segmented } from './components.tsx';
import type { Controller } from './controller.ts';
import { baseSymbol, fmtAgo, fmtDate, fmtMoney, fmtQty, fmtUsdt } from './format.ts';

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
  return (
    <div class="row wrap" style={{ marginTop: '10px' }}>
      <button class="btn primary" type="button" disabled={!s} onClick={() => s && c.openTicket(s)}>
        Review suggested order
      </button>
      {!s && <span class="tiny muted">Not enough free balance for a suggestion.</span>}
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
        const s = view ? suggestFor(c, view) : null;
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
  const valueUsdt = (asset: string, qty: number) => (asset === 'USDT' ? qty : (c.tickers.get(`${asset}USDT`)?.price ?? Number.NaN) * qty);
  const assets = a.info?.balances.map((b) => b.asset).filter((x) => x !== 'USDT') ?? [];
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
              Create a new key in Binance (API Management) with reading and spot trading on, withdrawals off. Do not reuse the key you pasted in chat. The key is saved in this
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
                      <div class="title">{b.asset}</div>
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
