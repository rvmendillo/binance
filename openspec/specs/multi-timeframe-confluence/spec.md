# multi-timeframe-confluence Specification

## Purpose

Score every timeframe, including custom ones, and combine them into one agreement-weighted view, the user's convergence strategy. Source: user requests 2026-11-22 to 2026-12-08; see docs/prd.md and docs/stories/.

## Requirements

### Requirement: Custom timeframes
The system SHALL build any valid timeframe from smaller candles with Binance-exact alignment, and SHALL reject invalid timeframes with a message.

#### Scenario: Invalid timeframe
- **WHEN** the user enters an unsupported timeframe
- **THEN** it is rejected with an explanation

### Requirement: Combine all analyses
The system SHALL score trend, momentum and stretch on every timeframe with all indicators and SHALL combine them, weighting higher timeframes more, into a score, bullish/bearish agreement and algorithm votes.

#### Scenario: Decision
- **WHEN** analysis finishes
- **THEN** the decision card shows the action and plain-language reasons

### Requirement: No look-ahead
Cutting the data at any point SHALL NOT change earlier decisions.

#### Scenario: Truncated data
- **WHEN** data is cut at candle N
- **THEN** decisions before N are identical
