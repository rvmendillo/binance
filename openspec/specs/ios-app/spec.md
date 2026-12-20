# ios-app Specification

## Purpose

Ship the app as an iPhone IPA built in CI. Source: user requests 2026-11-22 to 2026-12-08; see docs/prd.md and docs/stories/.

## Requirements

### Requirement: IPA build
CI SHALL run unit, browser and iOS tests and SHALL publish an unsigned IPA to the ios-latest release.

#### Scenario: Push
- **WHEN** a commit is pushed
- **THEN** tests run and a new IPA is attached when they pass

### Requirement: Native bridge
The page SHALL reach the account and outside sites only through a native bridge with a fixed allowlist of operations and URLs.

#### Scenario: Unknown URL
- **WHEN** the page asks for a URL not on the list
- **THEN** the bridge refuses
