# strategy-simulation Specification

## Purpose

Simulate the user's ETH plan and other styles on past and live data, so earnings outweigh losses before anything is suggested. Source: user requests 2026-11-22 to 2026-12-08; see docs/prd.md and docs/stories/.

## Requirements

### Requirement: User plan
The system SHALL simulate the plan: DCA buys in the 1500-1700 USD zone and below it, sells at 4000 USD or more, and ETH staking.

#### Scenario: Price below zone
- **WHEN** ETH is under 1500 USD
- **THEN** the plan counts it as a buy

### Requirement: Trading styles
The system SHALL offer long-term, day-trading and scalping styles for ETH and other coins, with fees, next-open fills and stops before targets.

#### Scenario: Style switch
- **WHEN** the user picks a style
- **THEN** the simulation re-runs and shows its trades and metrics

### Requirement: Edge filter
Short-term trades SHALL be taken only when a walk-forward model shows wins outweigh losses after costs; otherwise the style waits in cash.

#### Scenario: Random walk
- **WHEN** prices have no edge
- **THEN** the trader stays out
