# Proposal

## Why

The news card added last change reads one 3-day mood and one 5-day price move, and nothing else in the app uses it. The user asked for news over every timeframe and for news to count in all analysis and synthesis (story `docs/stories/news-1-news-in-every-timeframe.md`).

## What Changes

- News mood is measured per horizon (1h, 4h, 1d, 3d, 1w), and world-index and ETH moves are measured on the same horizons.
- Each horizon gets its own verdict (converging up, converging down, diverging, unclear), and the card shows a horizon table.
- A combined news score (weighted across horizons, like the timeframe confluence) joins the synthesis: it appears in the decision reasons, the ETH decision card and the trade-button gate.
- Trade gate: a buy also needs news on the fearful side (contrarian), a sell also needs news on the greedy side, unless the sell comes from the user's own target. Missing news never blocks; the gate states that news was not counted.
- Index prices are fetched hourly (one request per index) so short horizons have data.

## Capabilities

### New Capabilities
- `news-price-convergence`: reading world stock-market news per horizon, comparing it with price moves, and feeding the result into the decision and the trade gate.

### Modified Capabilities
- None (no living specs exist yet).

## Constitution

- I. Spec before code: story news-1 and this change.
- II. Tests gate every change: new unit and e2e tests; `npm test`, `npm run e2e`, iOS tests in CI.
- III. Privacy: news is fetched from a fixed public URL allowlist on the device; no account data or identifiers are sent.

## Impact

`src/engine/news.ts`, `src/data/account.ts` (gate), `src/ui/controller.ts`, `src/ui/news.tsx`, `src/ui/account.tsx`, decision reasons in `src/ui/screens.tsx`, the native chart URL (`ios/Confluence/BinanceBridge.swift` allowlist unchanged), tests, README, CHANGELOG.
The backtests and projections do not use news: there is no free news history to replay. The app says so.
