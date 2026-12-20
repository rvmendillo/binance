# binance Constitution

## Core Principles

### I. Spec before code
Every change starts as a BMAD story, then an OpenSpec change checked against this constitution. Larger features also get a Spec Kit feature folder (`specs/<n>-<name>/`).

### II. Tests gate every change
A change ships only when the project's tests pass. New behaviour comes with tests.
Gate: `npx tsc --noEmit`, `npm test` (vitest), `npm run build && npm run e2e` (Playwright), and the iOS tests in GitHub Actions. Every requirement in `openspec/specs/` has at least one test.

### III. Privacy
User data stays on the device unless the user chooses to share it. No personal details in logs, commits or third-party requests. Secrets never enter the repository or CI logs.

### IV. Code review
Code review uses BMAD only (`bmad-code-review`).

### V. Project principles
- No autotrading: nothing places, cancels or changes an order, stake or withdrawal without the user's tap and the native iPhone confirmation.
- API keys live only in the iOS Keychain; the web layer never sees the secret. The repository is public.
- The native layer reaches only allowlisted endpoints and URLs.
- iPhone first: works at 320 px wide without sideways scrolling. Money shows in PHP by default.

## Governance
This constitution overrides other practice. Amendments need a version bump and a note in the change that made them.

**Version**: 0.2.0 | **Ratified**: 2026-12-20 | **Last Amended**: 2026-12-20
