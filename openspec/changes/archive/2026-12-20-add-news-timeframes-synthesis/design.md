# Design

## Context

`src/engine/news.ts` scores headlines and compares a 3-day mood with 5-day daily index moves. The trade gate is `convergence()` in `src/data/account.ts`; the decision comes from `simulate()`. News is fetched by the native bridge (`fetchText`) from a fixed allowlist; the browser build has no news.

## Goals / Non-Goals

**Goals:** per-horizon mood, moves and verdicts; one combined news score used in decision reasons and the gate; safe fallback when news is missing.

**Non-Goals:** news in backtests or projections (no free headline history); new news sources; any automatic action.

## Decisions

- Horizons: 1h, 4h, 1d, 3d, 1w, weighted 1, 2, 3, 4, 5 (longer weighs more, same idea as `tfWeight`). Headline feeds rarely reach back past about a week, so longer horizons are not offered.
- Mood per horizon: mean headline score over headlines whose time is within the horizon; label bullish above +0.1, bearish below -0.1; at least 3 scored headlines.
- Combined score: weighted mean of horizons with a reading; `null` when none.
- Prices: one Yahoo chart request per index with `range=1mo&interval=1h`; move over horizon h = last close / close at or before (now - h) - 1. ETH from Binance 1h candles (already loaded for the app). Flat band 0.5% for 1d+, 0.2% for 1h/4h.
- Gate: `convergence()` gets an optional `news: number | null`. Buy needs `news <= -0.1`; sell from strength needs `news >= 0.1`; sell from `action === 'SELL'` unchanged. `null` adds a note "news not counted" and no check.
- Allowlist unchanged: the chart prefix already covers the new query.

## Risks / Trade-offs

- Word-list scoring is coarse; mitigated by requiring 3+ headlines and showing the headlines.
- Adding a gate check makes buys rarer. That matches the contrarian rule; the reason text names the news so the user sees why.
- Yahoo may change its feed; a failed index is skipped, and the fallback keeps the gate working.

## Review (bmad-code-review, quick)

Fixed: gate band edge now strict like the engine labels; a failed refresh clears the score so old news never counts; footer text; one load at a time; news loads at app start (not only when the card is open). Tests added for the band edge and the failed refresh.
Accepted: on nights and weekends the 1h and 4h stock moves are the last trading hours while headlines are current; the ETH column shows ETH on every coin screen, as the spec says.
