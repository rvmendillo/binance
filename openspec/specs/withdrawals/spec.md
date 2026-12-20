# withdrawals Specification

## Purpose

Withdraw coins without mistakes. Source: user requests 2026-11-22 to 2026-12-08; see docs/prd.md and docs/stories/.

## Requirements

### Requirement: Coin and network list
The system SHALL list every Binance coin (held coins first, Simple Earn LD* balances excluded) and SHALL offer networks only from Binance's own list as tappable rows; network and memo fields SHALL always be visible.

#### Scenario: Coin not held
- **WHEN** the user picks a coin they do not hold
- **THEN** its networks still show

### Requirement: Checks and confirmation
Each withdrawal SHALL be checked against the network's address and memo rules, minimum and step, and SHALL need the native confirmation with the full address plus Face ID or passcode.

#### Scenario: Bad address
- **WHEN** the address fails the network regex
- **THEN** the withdraw button stays disabled with the reason

### Requirement: Saved addresses
The system SHALL offer the user's Binance address book as a dropdown filtered by coin and network.

#### Scenario: Pick saved
- **WHEN** the user picks a saved address
- **THEN** address and memo fill in
