# Mobile connection recovery across layers

## Scope and baseline

On 2026-12-14 the integration branch `goat2_roam1214_integration` started at `bb53137d1d4b`. It covers mobile connectivity only. The parent owns device runs and landing. Treat every switch here as a synthetic input and count work as a proxy for radio use.

Observed before merging. In `apps/mobile`, `vp test run --project unit --maxWorkers=2 src/connection/platform.test.ts src/connection/directReRace.test.ts` passed 28 tests. The focused bridge race tests also passed before the pending-dial changes.

Inferred from source. GOAT 1 at `bd37d35b333b`, `apps/mobile/src/connection/platform.ts:81-105,114-146`, forwards type changes and app wakes. It has no GOAT 2 thread cursor or Pen replacement session to test. At `bb53137d1d4b`, `packages/client-runtime/src/goat2/resumeRaceE2e.test.ts:107-173` injects wakeups through a queue and substitutes a socket. Mobile `apps/mobile/src/connection/platform.ts:245-296,326-355` owns separate connectivity and path observations. The integration test must drive both through their native callbacks.

## Plan and audit

- Verify the bridge's handshake cancellation with a loopback peer. Count failed fetches and replacement dials. Check upload safety and distinguish a canceled setup from a refusal.
- Inject Expo network and app events and synthetic Pen traffic. Exercise the production mobile socket, driver, supervisor and subscription. Track socket opens, commands at the transport boundary, cursor positions and rendered projection data. Withhold a command reply across replacement. Distinguish a silent path, genuine offline and an explicit removal.
- Count background work while advancing time and check for listener leaks at teardown. Exercise visible recovery logic where the delivered code provides a seam.

Observed red at `bb53137d1d4b`. A Go `-overlay` supplied only `apps/mobile/modules/goat-pen/go/session_pool_roam_test.go` from test commit `c85594f729`. From that package, `go test -overlay "$overlay" -p 2 -parallel 2 -count=1 -v -run '^TestTunnelPool(EvictedHandshake|StoppedExchange)$' .` failed both cases. All 12 requests failed, the peer saw close after 2.995 s with no replacement dial, and 12 pre-stopped operations started 12 dials.

Inferred at `bb53137d1d4b`. The mobile outbox passes `resendAfterSocketLoss: false` and parks an uncertain result (`apps/mobile/src/state/threadOutboxDelivery.ts:433-439`). Exercise `startThreadTurn` with those options and check the unknown outcome as well as the count of raw sends. A plain 4401 can be a restarting host. Use the explicit unlisted answer for the terminal test (`packages/client-runtime/src/goat2/sessionRemovedPhone.test.ts:185-223`).

Observed green with the same command, this time overlaying the four changed Go files from `142ed30811d` on `bb53137d1d4b`. No fetches failed, one replacement served the 12 callers, zero pre-stopped operations dialed, and the loopback peer saw close after 6.26 ms. These are single samples from `session_pool_roam_test.go:22-145`, not device timing. The pre-merge mobile typecheck passed, as did the five runtime suites for connected leases, the existing resume race, phone removal, real supervisor dispatch and command methods (67 tests).
