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
(filled in as the work moves)

## Verification Proofs
(filled in as the work moves)

## Review
(filled in as the work moves)
