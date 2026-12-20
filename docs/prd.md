# PRD: Confluence, ETH strategy simulator for iPhone

Owner: the user. Built from the requests in this project's chat, 2026-11-22 to 2026-12-20. Epics: `docs/epics.md`. Stories: `docs/stories/`. Living specs: `openspec/specs/`.

## Goal

Decide when to buy and sell ETH (main focus) and other coins on Binance by checking every timeframe and every analysis together, and act on the real account only when the user confirms.

## Users

One trader in the Philippines, on iPhone, with a long-term ETH plan and an interest in day trading and scalping.

## Functional requirements

- FR1 Simulate ETH and other coins on Binance past and live candles as one record (spec `market-data`).
- FR2 The user's plan: DCA buys at 1500-1700 USD and below, sells at 4000 USD and above, ETH staking (`strategy-simulation`).
- FR3 Long-term, day-trading and scalping styles; short-term trades only with an edge where earnings outweigh losses (`strategy-simulation`).
- FR4 Convergence on all timeframes, custom ones included, combining every analysis and algorithm (`multi-timeframe-confluence`).
- FR5 Projections from the measured earnings rate (`projections`).
- FR6 Money in Philippine pesos by default (`currency-display`).
- FR7 iPhone IPA from CI (`ios-app`).
- FR8 Real account: balances, trades, orders, read-only endpoints; keys only in the iOS Keychain (`account-connection`).
- FR9 No autotrading: real-time suggestions; every order, cancel, stake and withdrawal needs the user's confirmation (`trade-gate`, `order-placement`).
- FR10 Preset buy and sell amount buttons; buttons only enable when all analyses converge, buying on fear and selling on greed (`trade-gate`).
- FR11 Withdrawals with networks from Binance's list, visible memo, saved addresses, every coin listed (`withdrawals`).
- FR12 Instant WBETH sale on the spot pair (`order-placement`).
- FR13 World stock-market news on every timeframe, compared with price moves, and counted in the decision and the trade gate (`news-price-convergence`).

## Non-functional requirements

- NFR1 Correctness: no look-ahead; indicators cross-checked against TA-Lib; tests for every feature ("make no mistakes, test thoroughly").
- NFR2 Security: the repository is public; API keys never enter it, CI or logs; withdrawals need Face ID or passcode.
- NFR3 Phone fit: no sideways scrolling at 320 px.

## Out of scope

Shorting, leverage, automatic order placement, news in backtests (no free headline history).
