# trade-gate Specification

## Purpose

Enable trade buttons only when every analysis converges, contrarian style. Source: user requests 2026-11-22 to 2026-12-08; see docs/prd.md and docs/stories/.

## Requirements

### Requirement: Contrarian convergence
Buy buttons SHALL enable only when the plan says buy and at least 80% of timeframe weight is bearish, scores are clearly negative and bearish votes are 2 to 1; sell buttons SHALL enable on the mirror bullish case or the user's own target.

#### Scenario: Most are buying
- **WHEN** the market is broadly bullish
- **THEN** buy buttons stay locked with the reasons shown

### Requirement: No autotrading
The system SHALL suggest orders in real time but SHALL NOT place, cancel or change any order without the user's tap and the native confirmation.

#### Scenario: Live suggestion
- **WHEN** a live candle flips the decision
- **THEN** a suggestion appears and nothing is sent
