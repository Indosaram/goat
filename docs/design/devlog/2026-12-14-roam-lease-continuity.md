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

| L5 | P2 | `connectedLease.ts:213-217` (fixed 150 ms grace) | Found while measuring: an idle relay socket answering in 220 ms can never answer inside the grace, so every wake dials a replacement beside it (the simulator's 27-52 replacements beside a working socket after L1-L4 were almost all this). |
| L6 | P3 | `connectedLease.ts:733-736` | A return to the foreground restarts the upgrade schedule even after a probe on the same path already landed on a relay again. |

## Plan (after the A review)
1. L1 handover in place (`supervisor.ts`): an attempt whose lease ended for a held replacement (resume race "replaced",
   upgrade "upgraded"), while the connection is still wanted, not suspended and the route still usable, publishes
   the replacement in place of the old session while the old socket is still open, then the old scope closes; the
   next attempt adopts it with no "connecting", no prepared reset, no setup slot and no setup sample. Anything else
   takes the clear path (session none, connecting, dial). An upgrade's direct session that closes during its idle
   wait is never handed over.
2. L2 path-event generations (`connectedLease.ts`): each path event (network back online, the network-changed
   wakeup) counts. A race a path event started keeps its replacement dial across later path events; the first such
   event arms one restart at `RESUME_SILENT_CUTOVER_MS` that later events never move. A "kept" answer or a
   replacement dial older than the newest event must answer a probe sent after it before it settles the race.
   Foreground-started (R9) and request races keep the immediate restart.
3. L3 frames: a wake race defers its dial one grace step at a time while the old socket keeps receiving frames,
   never past the wake cutover from the race's start. The probe stays authoritative on its own deadline. Request races
   unchanged.
4. L5 learned grace: twice the last wake-probe answer time on the same path kind (direct, relay), kept by the
   supervisor across leases, between 150 ms and `RESUME_PROBE_GRACE_MAX_MS` (1 s). GOAT 1 waited an RTT-based
   quiet period before switching (v1 `connectedLease.ts:88-104` @ origin/dev bd37d35b33).
5. L4 parking: the offline probe going silent while the device reports offline shows "offline" at once (truthful)
   but keeps the socket. The network's return races it like any wake (an answer resumes "connected" with the same
   session; silence dials a replacement beside it, handed over in place). Its close (a revocation, the silence
   watchdog) still ends the lease with the close's own failure. Retry on a parked lease dials at once; disconnect
   ends it.
6. L6: a foreground return does not restart the upgrade schedule once a probe on this path landed on a relay again;
   a path event or a direct candidate does.
7. Simulator accounting per the A review: per-socket release, a probe reply needs the socket alive when it lands,
   recovery from the network's return, "connected" over a released or missing session counts as false, zero-length
   transitions apart from visible interruptions, the headline defined once (`avoidableReconnects`: a swap of a
   still-working socket to no better a path, or a swap through session none and a status drop with its replacement
   already authenticated). The 4-slot gate contention case is a focused test.

## Decisions
- L1 changes one consumer-visible order: subscribers see the replacement published while the silent socket is
  still open (it closes at the same instant). `leaseRecovery.test.ts` pinned the old order (released before
  published); it now pins old -> new with no none in between. The real-session E2E showed why: with the old socket
  closed first, the thread stream lost its transport before the new session appeared.
- L4 is a contract change: "offline" can now hold a published session (the parked one). Consumers already saw a
  session while the device was offline for the 3 s before W4-2 parked; requests sent on it are delivered if the
  socket survives and fail as lost transport (resent on the next session) if it does not. Session-generation
  counters count only "connected", so a resumed parked lease does not bump them. Four W4-2 tests that pinned "no
  socket while offline" now pin "offline shown within 3 s, at most the parked socket kept, nothing dials".
- L2 trades the immediate restart on a duplicate path event (which threw the dial away) for a restart at most the
  cutover later when the dial really hangs.
- L5 slows a dead socket's replacement on a slow path: the dial starts at twice the last answer time (at most 1 s)
  instead of 150 ms. Recovery p95 still improves in every script (the dial is no longer thrown away).
- Not changed: upgrade probes after a path event (Part 8 TS-4: a move can open a direct path); in the simulator they
  are most of the remaining unused dials (9-28 per script) because cellular never offers a direct path.

## Verification Proofs
Simulator, same scripts and classification, base 75f3f89691 vs this branch (seeds 1-4, 101-123 supervisor events
each, 55 episodes):

| metric | base s1/s2/s3/s4 | branch s1/s2/s3/s4 | total base -> branch |
|---|---|---|---|
| avoidable reconnects | 34/33/30/33 | 0/0/0/0 | 130 -> 0 |
| session gaps (all subscriptions torn down) | 34/33/30/33 | 0/0/0/0 | 130 -> 0 |
| zero-length status drops | 28/24/24/31 | 0/0/0/0 | 107 -> 0 |
| visible interruptions (online) / ms | 6/9/6/2, 7800 ms | 4/7/5/2, 5200 ms | 23 -> 18 |
| sockets dialed | 83/84/84/90 | 39/38/32/47 | 341 -> 156 |
| dials that never carried the session | 48/50/53/56 | 20/18/9/31 | 207 -> 78 |
| replacements beside a working socket | 42/35/37/39 | 2/1/0/2 | 153 -> 5 |
| upgrade dials landing on a relay again | 6/8/4/12 | 18/16/9/28 | 30 -> 71 |
| recovery p95 (ms) | 2196/2117/2402/2582 | 1950/1541/1700/2420 | each lower |
| recovery p50 (ms) | 1250/1491/1319/1298 | 1480/1480/1480/1270 | +230 ms worst |
| "connected" over a dead socket (ms) | 132600 total | 97600 total | lower |

The remaining visible interruptions are offline spells longer than 3 s: "offline" is shown (truthful) and stays until
the parked socket answers after the network returns.

`goat2/resumeRaceE2e.test.ts` (real driver, Pen session and wire over the host double; 20 cycles of 5 healthy
network-changed notices then one silent drop with 2 new messages, requested by the coordinating thread):

| | base | branch |
|---|---|---|
| notices / silent swaps / opens | 120 / 20 / 21 | 120 / 20 / 21 |
| probes on swaps / on healthy bursts / setup status frames | 20 / 100 / 21 | 20 / 100 / 21 |
| reconnects on healthy bursts | 0 | 0 |
| transient status / zero-length / visible / degraded ms | 20 / 20 / 0 / 0 | 0 / 0 / 0 / 0 |
| session gaps | 20 | 0 |
| messages received / lost / repeated | 40 / 0 / 0 | 40 / 0 / 0 |
| each resubscription after epoch ep-1 and the last seen seq | yes | yes |

RED at base: `roamLease.test.ts` 12 of 16 fail (the 4 that pass at base are guards: disconnect during a dial, a
truly gone host, frames without a reply still dial, retry and disconnect while parked), the simulator bound fails
("expected 130 to be less than or equal to 13"), and the E2E fails on transient status and session gaps.

(gates: filled in below)

## Review
- A (plan audit), Codex `gpt-6.3-astra` high on f18ce5d513: BLOCK, three P1s, all taken into the plan above:
  L1 publish before the old scope closes, guard the upgrade candidate's close, keep explicit teardown and close
  codes; L2 a queued pre-move answer must not settle "kept" (fresh probe, non-sliding deadline); L3 bound the frame
  deferral from the wake. P2s taken: split zero-length transitions from visible interruptions and avoidable
  reconnects, fix recovery and lifetime accounting, slot contention case, real hard failures (revoked, gone host,
  disconnect). It also checked the consumers: durable subscriptions switch on session identity
  (`rpc/client.ts:531-545`), registry eviction waits for none on disconnect (`registry.ts:1304-1314`).
