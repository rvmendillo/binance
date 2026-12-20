# currency-display Specification

## Purpose

Show money in Philippine pesos at each day's real exchange rate. Source: user requests 2026-11-22 to 2026-12-08; see docs/prd.md and docs/stories/.

## Requirements

### Requirement: Peso default
The system SHALL show amounts in PHP by default, converted at each day's ECB USD/PHP rate, and SHALL allow switching to USD.

#### Scenario: Rates fail
- **WHEN** exchange rates cannot load
- **THEN** the app says so and shows no wrong peso amounts
