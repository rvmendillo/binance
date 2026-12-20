# market-data Specification

## Purpose

Load Binance public candles, past and live, as one continuous record without look-ahead or duplicates. Source: user requests 2026-11-22 to 2026-12-08; see docs/prd.md and docs/stories/.

## Requirements

### Requirement: Public data only
The system SHALL read market data only from Binance public endpoints (data-api.binance.vision, data-stream.binance.vision) without any API key.

#### Scenario: App start
- **WHEN** the app opens
- **THEN** candles load from public endpoints and no key is sent

### Requirement: History and live combined
The system SHALL extend the historical record with live candles as they close, and SHALL fetch candles missed while the device slept.

#### Scenario: Live candle closes
- **WHEN** a candle closes on the WebSocket
- **THEN** the simulation is extended by that candle with no seam

### Requirement: Fallbacks
The system SHALL fall back across hosts and to REST polling when WebSockets fail, and SHALL respect Binance rate limits (at most 5 stream messages a second).

#### Scenario: WebSocket blocked
- **WHEN** WebSockets cannot connect
- **THEN** prices update by REST polling

### Requirement: Clock safety
The system SHALL sync with the server clock and SHALL never expose an unfinished candle as finished.

#### Scenario: Wrong phone clock
- **WHEN** the phone clock is off
- **THEN** candles are still aligned and not corrupted
