# Roam visible recovery: a bounded follow-up experiment (roam1214 visible lane)

## Goal
Requested by the coordinating thread after the lease lane (`2026-12-14-roam-lease-continuity.md`, reviewed head
41fa0c973c, which stays untouched): cut the visible gaps and the work left after a roam, on a separate branch
`goat2_roam1214_visible` from 41fa0c973c. Scope: `packages/client-runtime/src/connection/**`, plus
`operations/{dispatch,resendAfterSocketLoss}.ts` and their tests. Keep a candidate only if offline, auth and long
resume stay truthful, requests stay idempotent with ambiguous results reported, nothing is sent twice or waits
stranded, and battery and the recovery tail are proven no worse. Explicit revocation is integration's; untouched.

## Starting point (41fa0c973c, simulator seeds 1-4)
- 23 visible interruptions (6/9/6/2), 7800 ms online-degraded: every one is an offline report followed by the 3 s
  offline check ending the lease; when the network returns the status shows offline/connecting until a full dial ends.
- 16 avoidable reconnects after an offline report (4/8/4/0): the socket survived the blip but the ended lease closed
  it, so the return dials a new one.
- 63 upgrade dials landing on a relay again (base 30): leases live longer, so their 30 s and 300 s probes fire.
- The rejected L4 (parking with the session still published) hazards: new requests went to a silent socket
  (`rpc/client.ts` `currentSession` only checks the session), dispatch's one-shot same-session check stranded a lost
  message for 10 minutes, the long-resume override was swallowed, a parked socket's close flashed connecting.

## Candidates
- V1 keep the socket through an offline spell, consumers as today: when the 3 s check finds a silent socket with the
  device offline (Pen targets only), the lease publishes no session and shows offline, exactly what consumers see on
  goat2, but keeps the socket inside the lease. The network's return races it like any wake: an answer to a probe sent
  after the return republishes the same session (no dial); silence dials a replacement beside it as today. The
  long-resume wake and Retry end it and dial (the goat2 override). A close while offline shows offline, not connecting.
  `dispatch.ts`: after its 5 s grace the pinned session counts whenever it is connected again (not only once).
- V2 remember a relay-confirmed upgrade across leases: an upgrade probe that landed on a relay at path-event count N
  tells the next lease at the same N to skip its 30 s probe (the 300 s step stays, and any path event or direct
  candidate resets it).

## Decisions
- V1 retained (pending review). What consumers see while the device is offline is exactly goat2's: phase offline, no
  session (`currentSession` fails "not connected" at once, subscriptions pause, no request reaches the silent
  socket), so the rejected L4 hazard of requests stranded on a published silent socket cannot occur. The socket stays in
  its lease (one socket, within the cap); the 3 s check, the 90 s silence watchdog and every close still apply. When the
  network returns, the wake race probes it: an answer republishes the same session (session first, then the connected
  state of the same generation); silence past the grace dials a replacement beside it, handed over as on the reviewed
  head, and "connected" is never shown for the kept socket before it answered. Retry and `application-active-long`
  while kept end the lease with a reset, so the supervisor dials past a stale offline report as goat2 does. A kept
  socket's close while offline goes to offline with no connecting state between (the failed-probe branch now skips
  "connecting" while the device reports offline; that branch only ran a zero-length flash there before). Only Pen
  targets keep a socket; others end the lease as before. `parkOffline` reports whether it kept the lease, so the
  monitor never believes it is kept when the supervisor's guard declined.
- `dispatch.ts`: after the 5 s grace the pinned session counts as soon as it is published and connected again (merged
  session and state changes), instead of one check at 5 s. The resend is the same command (same commandId; the host
  replays an accepted commandId from its receipt), still capped at 2 resends and the 10 minute bound, and a different
  session or available/blocked ends the wait as before. `resendAfterSocketLoss.ts` is unchanged: it only follows
  a transport loss, after which the same session cannot come back.
- V2 rejected: no change in any simulator metric (new relay leases nearly always start after a path event, so the
  remembered count never matches); reverted.
- Upgrade work examined, not changed: 94 of the 98 upgrade dials over the four scripts are the 2 s probe after a
  network-changed wakeup on a relay lease the race kept (54 on Wi-Fi, 40 on cellular). That is Part 8 TS-4 (a path
  change can open a direct route); client-runtime cannot tell cellular noise from a move that opened one. The platform
  knows the interface type; a saving belongs to `apps/mobile`'s path events (sibling lane).
- The 18 visible interruptions left are real offline spells: offline is shown while the device is offline, and for
  the probe round trip after the network returns (about 290 ms each, 5200 ms in total). Showing connected before the
  socket answers would be false.

## Verification Proofs
Simulator (same scripts and classification), reviewed head 41fa0c973c vs 12c6993f23, seeds 1-4:

| metric | 41fa0c973c | 12c6993f23 | total |
|---|---|---|---|
| avoidable reconnects (base 75f3f89691: 130) | 4/8/4/0 | 0/0/0/0 | 16 -> 0 |
| of those after an offline report | 4/8/4/0 | 0/0/0/0 | 16 -> 0 |
| sockets dialed (base 341) | 43/44/35/49 | 39/38/32/47 | 171 -> 156 |
| full dials | 7/10/7/3 | 1/1/1/1 | 27 -> 4 |
| dials that never carried the session | 18/16/8/29 | 20/18/9/31 | 71 -> 78 |
| upgrade dials landing on a relay again | 16/14/8/25 | 18/16/9/28 | 63 -> 71 |
| session gaps (no session while offline, truthful) | 6/9/6/2 | 6/9/6/2 | 23 -> 23 |
| visible interruptions / online-degraded ms | 6/9/6/2, 7800 | 4/7/5/2, 5200 | 23 -> 18 |
| recovery p50 (ms) | 1542/1480/1480/1299 | 1480/1480/1480/1270 | no seed slower |
| recovery p95 (ms) | 2135/1990/1700/2420 | 1950/1990/1700/2420 | no seed slower |
| "connected" over a dead socket (ms) | 105800 | 98200 | lower |

Unused dials rise by 7 (upgrade probes on leases that now survive a spell), total dials fall by 15 and full dials
(handshake plus every subscription) by 23.

RED at 41fa0c973c, GREEN at 12c6993f23: `roamLease.test.ts` "shows offline with no session, then the same session
again when its socket answers, with no dial", "a kept socket that stays silent after the return is replaced, never
shown connected", "a kept socket the host closes as revoked is blocked" (at 41fa0c973c no socket was kept, so there is
nothing to revoke: it stays offline; revocation handling itself is unchanged); `dispatch.socketLoss.test.ts` "resends
a lost message once on the same session when it comes back connected after an offline spell" (times out at
41fa0c973c: the one check at 5 s passed); `goat2/resumeRaceE2e.test.ts` "5 offline spells the socket survives"
(real Pen session over the host double, frames sent while offline land on return: same socket, one open, cursor
resume each spell, every message once and in order); the simulator bound. Guards that pass at both: long return past
a stale offline report dials at once, retry while kept dials at once, a kept socket closing while offline shows no
connecting or backoff, disconnect while kept leaves nothing. The four W4-2 tests in `leaseRecovery.test.ts` keep
"offline within 3 s, no session, nothing dialed while offline" and now allow the one kept socket.

Gates on 12c6993f23: `packages/client-runtime` 414 files / 4850 tests passed; `apps/mobile` src/connection 45 files /
405 passed, 1 skipped; `pnpm -r typecheck`, `pnpm lint:oxlint`, `pnpm check:ratchets` exit 0;
check-discipline (from 41fa0c973c) 0 findings.
NOT RUN: a device or a real network toggle; the Release Hermes proof (no `apps/mobile` file changed); PR CI (no PR).

## Review
(filled in as the work moves)
