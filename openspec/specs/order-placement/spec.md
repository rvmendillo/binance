# order-placement Specification

## Purpose

Place real orders only after checks and confirmation. Source: user requests 2026-11-22 to 2026-12-08; see docs/prd.md and docs/stories/.

## Requirements

### Requirement: Preset amounts
The system SHALL offer preset buy and sell amount buttons, run a Binance test order first, then ask for the native confirmation.

#### Scenario: Preset buy
- **WHEN** the user taps a preset when the gate is open
- **THEN** a test order runs, then the iPhone asks to confirm

### Requirement: Other actions
OCO stop and target, ETH stake and redeem, instant WBETH sale on WBETHETH or WBETHUSDT, and cancel all SHALL each need the native confirmation.

#### Scenario: WBETH
- **WHEN** the user sells WBETH
- **THEN** it is sold on the spot pair instead of the slow redeem
