# Roam lease continuity: Wi-Fi <-> cellular without avoidable reconnects (roam1214 lease lane)

## Goal
While a phone (iOS or Android) streams a Bot or Thread answer and moves between Wi-Fi and cellular, the connection
layer in `packages/client-runtime/src/connection/**` must not show or cause reconnects a working path could spare,
and must not dial sockets it does not need (battery, and every extra Pen dial competes with the working session on
the host). Hard failures stay truthful and interruptible. No wire changes; no timeout lowered on a hunch. Mobile path
events (`apps/mobile/src/connection/**`) and visible cache/replay belong to sibling lanes.

Base: `origin/goat2` 75f3f89691 (2026-12-14). Prior work read first: #5960 (devlog
`2026-12-14-mobile-resume-freeze-connection-layer.md`: R1 wake cutover, R9 race restart, R10 wake after tunnel
eviction), #5994 (Pen cancels abandoned mobile dials before they evict a working session), #6018 (lists and thread
work stay visible while reconnecting), #6027 (opt-in Rust Pen transport, same JS contract). GOAT 1 (v1
`packages/v1/client-runtime/src/connection/` before Stage 3 PR-4, now these files) had the same lease monitor; the
resume race and upgrade probe are GOAT 2 additions.

## Method: deterministic roam simulator (red baseline)
`roamSimulation.testkit.ts` drives the real `EnvironmentSupervisor` and lease monitor with the fake Pen driver on
TestClock. A socket lives on an interface: one on a Wi-Fi the phone left is dead (silent, no close until a 90 s silence
watchdog), one on cellular keeps working after the phone joins Wi-Fi, a 1-6 s blip on the same network keeps its
sockets. Wi-Fi sessions are direct (250 ms dial, 40 ms RTT), cellular ones relay (900 ms dial, 220 ms RTT); a streamed
answer queues a probe reply 250 ms behind its frames. Each seed scripts 55 episodes 6-40 s apart: handoff through a brief
offline, handoff without one, back to Wi-Fi, blips, short and long foreground returns (some after a roam while away
with the foreground and network wakeups landing together, either order), duplicate network-changed wakeups (35%,
150-1200 ms apart) and VPN noise; half of it while streaming (pending reply, frames flowing).

Baseline at 75f3f89691 (seeds 1-4):

| metric | s1 | s2 | s3 | s4 |
|---|---|---|---|---|
| supervisor events | 110 | 114 | 123 | 101 |
| sockets dialed (full / replacement / upgrade) | 83 (7/63/13) | 84 (10/59/15) | 84 (7/69/8) | 90 (3/73/14) |
| dials that never carried the session | 48 | 50 | 53 | 56 |
| replacement dials beside a still-working socket | 42 | 35 | 37 | 39 |
| ready epochs dropped (left "connected") | 34 | 33 | 30 | 33 |
| of those, replacement already authenticated (handover) | 28 | 24 | 24 | 31 |
| session swaps / session cleared to none | 34/34 | 33/33 | 30/30 | 33/33 |
| avoidable reconnects | 34 | 33 | 30 | 33 |
| recovery p50 / p95 (ms) | 1714/3638 | 2444/3953 | 2171/4429 | 2300/4704 |

## Findings (baseline line numbers)
| id | sev | where | finding |
|---|---|---|---|
| L1 | P1 | `supervisor.ts:1169,1235`, `connectedLease.ts:742,595` | Every swap to a held replacement (resume race "replaced", upgrade "upgraded") ends the attempt through `ensuring(clearLease)`: the session goes to none (every thread/shell/config stream switches to empty, initial config reads none) and the next attempt reports "connecting" before it adopts the already-authenticated socket; it also queues for an establishment slot (`supervisor.ts:890`) behind other machines' cold dials. Proven: 24-31 handover drops per script. |
| L2 | P1 | `connectedLease.ts:705-721` | A network signal during a network-started wake race kills its replacement dial and starts over: NetworkChanged online then the network-changed wakeup of the same move (mobile sends it after eviction, <= 500 ms + forget), or a duplicate path event, each throw away a dial and delay recovery by its elapsed time. |
| L3 | P2 | `connectedLease.ts:213-217` | A working socket whose probe reply takes over 150 ms (relay RTT, reply queued behind a streamed answer) gets a replacement dialed beside it on every wake; when the dial wins, a working session is swapped. 35-42 per script. |
| L4 | P3 | `connectedLease.ts:569-577` | A blip over 3 s ends a lease whose socket would survive (offline probe parks). Truthful by design (W4-2); recorded, unchanged. |

## Plan
1. L1 handover in place (`supervisor.ts`): when an attempt ends with a held, adoptable replacement and the
   connection is still wanted, keep the old session published until the new one replaces it (old socket still closes
   first, as today), skip the "connecting" report, the prepared reset and the establishment slot, and publish
   "connected" with the next generation. Anything that cannot adopt (route no longer usable, not desired, suspended,
   offline) takes today's path: clear, connecting, dial. Disconnect, auth change and close codes unchanged.
2. L2 coalesce network signals (`connectedLease.ts`): a race started by a network signal keeps its replacement
   dial across a further network signal; that signal only arms a stall check, and a race still unsettled
   `RESUME_SILENT_CUTOVER_MS` after it restarts on the current path. Foreground-started races (R9) and request
   races keep the immediate restart.
3. L3 liveness evidence (`connectedLease.ts`): after the 150 ms grace, the race dials only once the old socket has
   received no frame for one grace step; frames arriving after the race began prove the receive path is up, so a
   streaming socket is not raced while its probe reply waits behind frames. The probe still decides; budgets and
   cutover unchanged.
4. Tests: simulator red/green bounds; focused supervisor tests for each fix including the negative cases (dead socket
   still recovers within the cutover; disconnect, auth revocation and a truly gone host stay truthful; never more than
   two sessions). `goat2/resumeRaceE2e.test.ts` (real driver and Pen session over a host double) extended to 20
   cycles of 5 healthy network-changed notices then one silent drop with 2 new messages (requested by the
   coordinating thread): cursor resume per subscription, every message once in order, one open socket, zero
   reconnects on healthy bursts, transient status and probe frames counted apart, degraded time measured, zero-length
   transitions told apart from visible interruptions.
5. Gates: `vp test run` in `packages/client-runtime` (bounded workers), `pnpm -r typecheck`,
   `pnpm lint:oxlint`, `pnpm check:ratchets`, check-discipline.

## Decisions
(filled in as the work moves)

## Verification Proofs
(filled in as the work moves)

## Review
(filled in as the work moves)
