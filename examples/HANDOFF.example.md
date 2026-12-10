# Handoff: Per-user rate limiting for the public API

> 2026-12-10 16:42 · branch `feat/rate-limit` @ `a41c9e2` · 3 uncommitted file(s) · written by Claude Code

## 1. Goal & Current Status
We're adding per-API-key rate limiting (100 req/min, Redis-backed sliding window) to the Express API so one noisy client can't starve the rest. The middleware works and is wired into `/v1/*`, but the integration test for the `Retry-After` header still fails because the header is sent in milliseconds instead of seconds.

## 2. Completed Changes
- `src/middleware/rateLimit.ts` — new sliding-window limiter using `MULTI` + `ZREMRANGEBYSCORE`; keyed by `req.apiKey.id`
- `src/app.ts` — mounted `rateLimit()` after `authenticate()` on the `/v1` router (order matters: needs `req.apiKey`)
- `src/config.ts` — added `RATE_LIMIT_PER_MIN` (default `100`) and `RATE_LIMIT_WINDOW_MS`
- `test/helpers/redis.ts` — `flushTestRedis()` helper so tests don't leak counters into each other
- `docs/api.md` — documented `429` responses and the `X-RateLimit-*` headers

## 3. In-Progress / Broken Right Now
- **Failing:** `npm test -- test/integration/rateLimit.test.ts -t "sets Retry-After"`
  ```text
  Expected: "37"
  Received: "37412"
    at test/integration/rateLimit.test.ts:58:41
  ```
- **Half-finished:** `retryAfterMs` is computed correctly at `src/middleware/rateLimit.ts:44`, but line 51 passes it straight to `res.set('Retry-After', ...)`; it needs `Math.ceil(ms / 1000)`.
- **Tried and ruled out:** `express-rate-limit` with `rate-limit-redis` — its fixed window allowed 2× bursts at window edges, which is the bug we're fixing. Don't reintroduce it.

## 4. Exact Next Steps
1. [ ] In `src/middleware/rateLimit.ts:51`, change the header to `String(Math.ceil(retryAfterMs / 1000))`
2. [ ] Run `npm test -- test/integration/rateLimit.test.ts` — all 9 tests should pass
3. [ ] Add a unit test for the window boundary (request at `t = 59.9s` then `t = 60.1s`)
4. [ ] Run the full suite with `npm test`, then `npm run lint`
5. [ ] Commit as `feat(api): per-key sliding-window rate limiting` and open a PR against `main`

## 5. Resume Prompt
```text
I'm working on a TypeScript Express API (Node 20, Redis, Vitest). On branch
feat/rate-limit I've added per-API-key sliding-window rate limiting
(100 req/min) in src/middleware/rateLimit.ts, mounted after authenticate()
in src/app.ts.

Everything works except one failing integration test:
  npm test -- test/integration/rateLimit.test.ts -t "sets Retry-After"
  Expected: "37"  Received: "37412"
Cause: src/middleware/rateLimit.ts:51 sends Retry-After in milliseconds; it
must be whole seconds (Math.ceil(ms / 1000)).

Constraints: keep the Redis sliding window (MULTI + ZREMRANGEBYSCORE). Do NOT
switch to express-rate-limit — its fixed window allows 2x bursts, which is the
bug this branch fixes.

First, fix line 51 and get that test passing. Then add a unit test for the
window boundary (59.9s vs 60.1s), run `npm test` and `npm run lint`.

Read HANDOFF.md first, then run
`npm test -- test/integration/rateLimit.test.ts` to confirm the current state.
```
