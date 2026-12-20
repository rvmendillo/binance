# account-connection Specification

## Purpose

Connect the user's own Binance account safely. Source: user requests 2026-11-22 to 2026-12-08; see docs/prd.md and docs/stories/.

## Requirements

### Requirement: Keys in Keychain
API keys SHALL be stored only in the iOS Keychain; the page SHALL never see the secret; keys SHALL never be in the repository or logs.

#### Scenario: Save keys
- **WHEN** the user saves a key
- **THEN** the page stores no secret and the native layer signs requests

### Requirement: Read endpoints
The system SHALL show balances, trades, open orders and read-only endpoint buttons, and SHALL warn when a key can withdraw or has no IP restriction.

#### Scenario: Endpoint button
- **WHEN** the user taps a read endpoint
- **THEN** its result is shown and nothing changes on the account
