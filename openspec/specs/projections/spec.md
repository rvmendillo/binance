# projections Specification

## Purpose

Project future results from the measured earnings rate. Source: user requests 2026-11-22 to 2026-12-08; see docs/prd.md and docs/stories/.

## Requirements

### Requirement: Earnings projection
The system SHALL project the plan forward from its measured rate with compounding and Monte Carlo ranges.

#### Scenario: Projection screen
- **WHEN** the user opens Projection
- **THEN** median and range outcomes are shown
