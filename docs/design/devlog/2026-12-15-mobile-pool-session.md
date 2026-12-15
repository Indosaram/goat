# Mobile Pool ownership through a Pen handover

## 2026-12-15 · Plan

On goat2_botopen1215_owner, base ad8c76bf4a plus 466b03e4702 gave merge 47deaa3d56.
At that merge, apps/mobile/src/features/goat-bot/mobilePoolOwner.ts:62-100
ranks sockets by creation time and learns a subscription from any status.
packages/client-runtime/src/connection/supervisor.ts:1183-1187,1241 publishes
the actual session, including a handover while the old lease is open.
GOAT 1 at 916b5ccc1b2 packages/client-runtime/src/connection/supervisor.ts:367,1082
also publishes and clears sessions, but lacks this Pen handover and Pool feed.

Bind mobile readings to those publications and the existing synchronous
subscription callback in packages/client-runtime/src/goat2/wire.ts:441-459.
Exercise a candidate loss, a winning replacement, a probe, denial and close
with synthetic data and the production session and supervisor. Check route
selection, pending sends, package types and the roaming regression suites.
Integration owns native evidence and landing.
