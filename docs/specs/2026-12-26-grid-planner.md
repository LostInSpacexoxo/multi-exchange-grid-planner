# Grid planner v0.1.0

## Goal
Plan and compare spot and perpetual grids against public exchange books. Allow explicitly authorized limit orders and cleanup scoped to a local ownership record.

## Decisions
Use the ten requested SDK clients for all exchange I/O and preserve their attribution defaults. Normalize instrument units and top of book before decimal calculations. Estimate adjacent round trips using a stated fee assumption. Fail closed on invalid grids, missing credentials or unconfirmed order outcomes. Default to previews. Enforce order, grid and journal exposure limits under a local lock. Keep secrets out of output and disk.

## Acceptance criteria
All five commands support offline help and readable or JSON results. Public operations need no keys. Live actions require explicit opt-in and venue credentials. Cleanup uses only matching journal entries. Document Hyperliquid referral and builder fees and show a live notice. Ship a strict TypeScript ESM package for Node 20+ with a CLI and library.

## Test plan
Cover math, book and precision checks, limits, ownership, failure recovery and notices offline. Intercept actual SDK order requests to verify attribution. Gate a separate public planning suite with RUN_LIVE_TESTS=1. Check types, lint, build and inspect and smoke-test the installed tarball. Do not contact production during development.
