# news-price-convergence Specification

## Purpose

Read world stock-market news over the same horizons as the price analysis, compare it with actual price moves, and count it in the decision and the trade gate.

## Requirements

### Requirement: News mood per horizon
The system SHALL compute a headline mood for each horizon 1h, 4h, 1d, 3d and 1w from headlines published within that horizon, and SHALL mark a horizon as having no reading when fewer than 3 headlines in it are scored.

#### Scenario: Recent bullish headlines
- **WHEN** the last hour has 4 scored headlines, all positive
- **THEN** the 1h mood is bullish with a positive score

#### Scenario: Too few headlines
- **WHEN** a horizon has fewer than 3 scored headlines
- **THEN** that horizon shows no reading and does not count in the combined score

### Requirement: Price moves per horizon
The system SHALL compute the average world-index move and the ETH move over each horizon from the latest prices.

#### Scenario: Hourly index prices
- **WHEN** hourly closes for an index are available
- **THEN** its 1h, 4h, 1d, 3d and 1w moves are shown

### Requirement: Verdict per horizon
The system SHALL give each horizon a verdict: converging up when news is bullish and prices rose, converging down when news is bearish and prices fell, diverging when they point opposite ways, otherwise unclear.

#### Scenario: Opposite directions
- **WHEN** the 1d mood is bearish and world stocks rose more than the flat band
- **THEN** the 1d verdict is diverging

### Requirement: News in the synthesis
The system SHALL combine the horizon moods into one news score, weighting longer horizons more, and SHALL show it in the decision reasons.

#### Scenario: Decision reasons
- **WHEN** news is loaded
- **THEN** the decision lists the news score, its direction and how many horizons agree

### Requirement: News in the trade gate
The trade buttons SHALL unlock a buy only when, in addition to the existing checks, the combined news score is bearish, and SHALL unlock a sell from market strength only when the news score is bullish. A sell triggered by the user's own target SHALL NOT wait for news. When news is not available the gate SHALL use the existing checks and SHALL say that news was not counted.

#### Scenario: Bullish news blocks a contrarian buy
- **WHEN** every price check says buy and the news score is bullish
- **THEN** the buy buttons stay disabled and the reason names the news

#### Scenario: News unavailable
- **WHEN** no news source answered
- **THEN** the gate decides on the price checks alone and shows "news not counted"

### Requirement: No automatic trading
The news layer SHALL NOT place, cancel or change any order; every order still needs the user's confirmation on the device.

#### Scenario: News flips while app open
- **WHEN** news refresh changes the gate to open
- **THEN** buttons enable but nothing is sent until the user taps and confirms
