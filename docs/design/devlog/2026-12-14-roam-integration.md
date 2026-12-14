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

## Integrated inputs and independent checks

- Native `142ed30811d` merged at `7167ee7c16`. The independent Grok audit found no P0/P1. Its residual risks are a real timeout coinciding with eviction, a concurrent non-cancellation setup error reaching waiters, and a silent peer holding a slot after confirmation. In `apps/mobile/modules/goat-pen/go`, the race run below passed 69 cases including subtests with no skips. The 12 queued GETs used one replacement and had no failures. The two upload replay guards passed. `go vet -p 2 .` and `gofmt -l direct.go session_pool*.go` were clean.
- The separate loopback Pen tests in `pen` passed four top-level tests plus two subtests. Seed 20261204 exercised 8 handoffs, 6 cuts, 3 background transitions and 2 revocations. It counted 21 answers, 14 unknown and 5 unsent outcomes. The test checks for orphaned sessions and duplicate runs. It does not demonstrate delivery of unanswered commands.
- Chats `bea249a524` merged at `5fc955fa0a`. The 67-file selection in [the Chats devlog](2026-12-14-mobile-chat-roaming.md#checks), run locally with two workers, passed 621 tests, with no skips. This includes the mounted Bot and Thread components, tab selection, revoked access, pending sends and draft recovery.
- Wake `d83ef199bc` merged at `60470791f9`. At `7b8081e7a5` ten paired background changes over 30 virtual seconds added 30 network reads, 30 tailnet reads, ten relay resets and ten evictions. The first harness also left optional subscriptions pending, so its extra wire probes were not an idle control. At `4ae259a664` the host answers those subscriptions and the test checks that no requests are pending. The same ten changes add zero reads, resets, evictions, dials or writes.

```sh
# apps/mobile/modules/goat-pen/go
go test -race -p 2 -parallel 2 -count=1 -v -run 'Test(TunnelPool|EvictTunnelSessions|TheDefaultPool|CloseIdleForNode|CancelReleasesPendingPenHandshake|PreCanceled|FetchToSink|Upload|HTTPTunnel|RefusedOpen|ABusyOpen|OverCapOpen|ANotListedOpen|AnUnregisteredOpen)' .
# pen
go test -p 2 -parallel 2 -count=1 -race -v -run 'Test(CanceledWinnerLeavesFourPhoneSessionsAlive|DialAttemptCloseOnlyCancelsSetup|DialsShareOneRelayTunnelWhereTheRelayOffersIt|ASeededSimulationOfDropsForegroundSwitchesAndRevocationLeavesNoOrphansAndNoDuplicateRuns)$' ./mobile
```

## A new path after 24 seconds of flapping

Observed with `pnpm --filter @goat/mobile exec vp test run --project unit --maxWorkers=1 src/connection/roaming.integration.test.ts`. At `4ae259a664` the 60 paired Expo/native changes used three runs. The switch to a silent path three seconds later never started the fourth eviction in the test window. The two immediate runs and trailing debounce had consumed the one-minute budget. At `a552024733`, `apps/mobile/src/connection/directReRace.ts:162-176` keeps the second immediate run available while changes are still arriving within one debounce interval. The next move starts fresh, waits for the bounded eviction, then replaces the silent socket and resumes at the saved cursor. The change keeps the existing window and cooldown. It cannot guarantee immediate recovery for arbitrary sequences of separate bursts that exhaust both urgent runs.

## Coupled checks before the lease input

At `11223476b6`, `apps/mobile/src/connection/roaming.integration.test.ts:194-374` runs the actual platform streams, PenSocket, connection driver, supervisor, RPC session, thread adapter and thread batch reducer. Expo, the native Pen module and host are doubles. Time advances on the JS timer and Effect test clocks. The two clocks advance in steps, so the bounds are observations at checkpoints, not latency measurements.

- Lines 397–493. A healthy short wake and type change keep one socket and one subscription. Two separate silent switches resume after the last caught-up cursor. A duplicate assistant event does not duplicate the nine expected projected messages. A mobile turn whose reply was lost produces one raw send and an uncertain outbox action. The harness uses the mobile resend option, not a running on-device outbox worker.
- Lines 494–532 and 650–751. The thread retains history offline and writes the edited draft to an in-memory Expo file before the same-type recovery is checked. The mounted Bot draft-owner hook controls a DOM editor. The real Bot queue issues one channel ingest, holds an unconfirmed row after the connection closes and reconciles against a matching replayed client request ID. Neither the DOM editor nor the separate mounted component tests exercise native keyboard or scroll behavior.
- Lines 753–857. During a slow replacement the first projection stays present at 1.7 virtual seconds and the missed answer arrives after opening. In Android mode, 20 unvalidated standby notices over ten minutes yield only 20 solicited pongs, no extra opens, relay resets or evictions. A subsequent native-only split-tunnel VPN change recovers a silent session.
- Observed at `11223476b6`. Seven wake, tunnel and revocation test files passed 130 tests with two workers. Mobile typecheck and changed-file Oxlint passed. The integration test still exposed extra dials after explicit unlisting. The permission state reached the mobile presentation and the revocation handler deduplicated the wipe. The old supervisor treated a later path signal as a reason to redial. An additional test observed a second attempt after a replacement itself already reported unlisting.

NOT RUN: iOS and Android builds, devices, production handoffs, energy measurements, cold process restart, release or CI. The parent owns on-device evidence, including the paired Release Hermes screenshot.

## Refusal during handover

The provisional lease input `175ca18f75` merged at `704f867c1a`. Its offline parking behavior is under review. The parent reported that a follow-up will remove parking. Treat these results as intermediate.

Observed at `5889cf7d41`. Four of twelve coupled tests failed. A denied replacement retried on a fresh socket or left the supervisor showing offline. A direct upgrade that reported an explicit unlisting invoked the revocation wipe but left the relay marked connected. Inferred from `packages/client-runtime/src/connection/connectedLease.ts:329-362,374-388` and `supervisor.ts:1426-1431`: the monitor treated the refusal like any other failed dial, and the blocked supervisor accepted a path change as reason to retry.

At `34a26dda6d` the lease monitor propagates a Pen server credential refusal from either kind of dial. While blocked by that refusal the supervisor ignores passive path and app wakeups but accepts connect, disconnect, retry or credential changes. A restarting host still uses transient backoff. All 12 coupled tests and the 50-file client-runtime selection (671 tests) passed. The mobile startup graph on iOS and Android, launch metrics, splash coordination and mobile connection tests passed 489 cases with the opt-in fleet measurement skipped. The speed branch was not in this run. The connectivity diff leaves startup entrypoints, App and feed UI untouched.
