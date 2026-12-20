import { useEffect } from 'preact/hooks';
import type { Controller } from './controller.ts';
import { fmtAgo, fmtPct } from './format.ts';

const VERDICT = {
  'converging-up': { pill: 'BUY', label: 'Converging up' },
  'converging-down': { pill: 'SELL', label: 'Converging down' },
  diverging: { pill: 'HOLD', label: 'Diverging' },
  unclear: { pill: 'WAIT', label: 'Unclear' },
} as const;

/** Global stock-market headlines vs what world indexes (and ETH) actually did. */
export function NewsCard(props: { c: Controller }) {
  const { c } = props;
  const n = c.news;
  useEffect(() => {
    if (!n.updated && !n.loading) void c.loadNews();
    // headlines and prices move; refresh every 15 minutes while the app is open
    const t = setInterval(() => void c.loadNews(), 15 * 60_000);
    return () => clearInterval(t);
  }, []);
  const r = n.result;
  const top = [...n.headlines].filter((h) => h.score !== 0).slice(0, 8);
  return (
    <section class="card" data-testid="news-card">
      <div class="row between" style={{ marginBottom: '8px' }}>
        <h2 style={{ margin: 0 }}>World news vs prices</h2>
        <button class="btn ghost" type="button" disabled={n.loading} onClick={() => void c.loadNews()}>
          {n.loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      {n.error && <div class="note">{n.error}</div>}
      {r && (
        <div class="stack">
          <div class="decision">
            <span class={`pill ${VERDICT[r.verdict].pill}`}>{VERDICT[r.verdict].label}</span>
            <div class="headline">{r.text}</div>
          </div>
          <div class="kv">
            <div>
              <div class="k">Headline mood (3 days)</div>
              <div class={`v ${r.mood.score > 0.1 ? 'buy' : r.mood.score < -0.1 ? 'sell' : ''}`}>
                {r.mood.label} ({r.mood.score >= 0 ? '+' : ''}
                {r.mood.score.toFixed(2)})
              </div>
            </div>
            <div>
              <div class="k">Positive / negative</div>
              <div class="v">
                {r.mood.positive} / {r.mood.negative}
              </div>
            </div>
            <div>
              <div class="k">World stocks, 1 week</div>
              <div class={`v ${r.stocks5d >= 0 ? 'buy' : 'sell'}`}>{fmtPct(r.stocks5d, 1)}</div>
            </div>
            <div>
              <div class="k">ETH, 1 week</div>
              <div class={`v ${(r.eth5d ?? 0) >= 0 ? 'buy' : 'sell'}`}>{r.eth5d === null ? '–' : fmtPct(r.eth5d, 1)}</div>
            </div>
          </div>
          {n.combined && (
            <div class="small" data-testid="news-score">
              Combined news score <b class={n.combined.score > 0.1 ? 'buy' : n.combined.score < -0.1 ? 'sell' : ''}>{n.combined.score >= 0 ? '+' : ''}{n.combined.score.toFixed(2)} ({n.combined.label})</b>, used in the decision and the trade buttons: buys wait for bearish news, sells from strength wait for bullish news.
            </div>
          )}
          <div class="scroll-x">
            <table class="table" data-testid="news-horizons">
              <thead>
                <tr>
                  <th>Horizon</th>
                  <th>News</th>
                  <th>Stocks</th>
                  <th>ETH</th>
                  <th>Verdict</th>
                </tr>
              </thead>
              <tbody>
                {n.horizons.map((h) => (
                  <tr>
                    <td>{h.id}</td>
                    <td class={h.mood ? (h.mood.score > 0.1 ? 'buy' : h.mood.score < -0.1 ? 'sell' : '') : 'faint'}>
                      {h.mood ? `${h.mood.score >= 0 ? '+' : ''}${h.mood.score.toFixed(2)} (${h.mood.scored})` : 'too few'}
                    </td>
                    <td class={h.stocks === null ? 'faint' : h.stocks >= 0 ? 'buy' : 'sell'}>{h.stocks === null ? '–' : fmtPct(h.stocks, 1)}</td>
                    <td class={h.eth === null ? 'faint' : h.eth >= 0 ? 'buy' : 'sell'}>{h.eth === null ? '–' : fmtPct(h.eth, 1)}</td>
                    <td>{VERDICT[h.verdict].label}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div class="scroll-x">
            <table class="table">
              <thead>
                <tr>
                  <th>Index</th>
                  <th>1 day</th>
                  <th>1 week</th>
                </tr>
              </thead>
              <tbody>
                {n.moves.map((m) => (
                  <tr>
                    <td>{m.name}</td>
                    <td class={m.d1 >= 0 ? 'buy' : 'sell'}>{fmtPct(m.d1, 1)}</td>
                    <td class={m.d5 >= 0 ? 'buy' : 'sell'}>{fmtPct(m.d5, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div class="list">
            {top.map((h) => (
              <div class="item">
                <span class={`chip ${h.score > 0 ? 'up' : 'down'}`}>{h.score > 0 ? '+' : '−'}</span>
                <div class="main">
                  <div class="small" style={{ fontWeight: 600 }}>
                    {h.link ? (
                      <a href={h.link} target="_blank" rel="noopener" style={{ color: 'inherit' }}>
                        {h.title}
                      </a>
                    ) : (
                      h.title
                    )}
                  </div>
                  <div class="sub">
                    {h.source} · {fmtAgo(h.time)}
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div class="tiny faint">
            {n.headlines.length} headlines from Yahoo Finance, MarketWatch and Google News, scored with a market word list. Index prices from Yahoo Finance. News is not in backtests or projections (no free headline history). Updated{' '}
            {fmtAgo(n.updated)}. Information only: it does not unlock or place trades.
          </div>
        </div>
      )}
    </section>
  );
}
