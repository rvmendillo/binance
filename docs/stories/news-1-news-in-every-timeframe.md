# Story news-1: News in every timeframe and in every analysis

Status: done
Epic: E7
Change: `openspec/changes/add-news-timeframes-synthesis`

## Story

As a trader using the app,
I want the world stock-market news read over the same timeframes as the price analysis, and counted in the decision and the trade-button gate,
so that a trade only unlocks when the news, the prices and every algorithm agree.

## Request

"news should include all timeframes as well and include it in all analysis and synthesis" (user, 2026-12-20), following "scrape news about the global stock market and see if it converges with the actual movement of prices".

## Acceptance criteria

1. News mood and price moves are shown for each horizon: 1h, 4h, 1d, 3d, 1w.
2. Each horizon says whether news and prices converge, diverge or are unclear.
3. The news layer is part of the decision reasons and of the trade-button gate: buys need bearish news (fear), sells need bullish news, or the user's own target.
4. When news cannot load (browser, offline, no sources), the gate says so and works as before; it never blocks on missing news.
5. Nothing trades automatically; every order still needs the user's confirmation.
6. Unit and end-to-end tests cover the horizons, the gate and the fallback.
