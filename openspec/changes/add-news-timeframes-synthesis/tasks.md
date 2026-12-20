# Tasks

## 1. Engine

- [x] 1.1 Add horizons, per-horizon mood, per-horizon moves from hourly closes, per-horizon verdicts and combined news score to `src/engine/news.ts`
- [x] 1.2 Unit tests with the fixtures (hourly chart fixture added) for each requirement scenario

## 2. Gate and synthesis

- [x] 2.1 Add optional news score to `convergence()`; buy/sell checks and "news not counted" note
- [x] 2.2 Pass news score from the controller to the gate and add news lines to the decision reasons
- [x] 2.3 Unit tests: bullish news blocks buy, bearish news blocks strength sell, target sell ignores news, null news falls back

## 3. UI

- [x] 3.1 Controller loads hourly index charts and ETH 1h moves; keeps the combined score
- [x] 3.2 News card shows the horizon table (mood, stocks, ETH, verdict) and the combined score
- [x] 3.3 E2E: horizon table renders; gate reason mentions news; browser fallback

## 4. Docs and gate

- [x] 4.1 README and CHANGELOG entries; note that backtests do not use news
- [ ] 4.2 Test gate: typecheck, `npm test`, build, `npm run e2e`, CI iOS tests pass
- [ ] 4.3 Code review with `bmad-code-review`
