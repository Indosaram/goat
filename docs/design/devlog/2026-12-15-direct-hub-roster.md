# First direct Hub roster on mobile

## Plan and evidence at f228f8aa9b7

The managed branch goat2_botopen1215_live starts at 4f6ac622f7. Verified with
`git diff --exit-code f228f8aa9b7 4f6ac622f7 -- packages/client-runtime packages/goat2-client packages/contracts packages/contracts-rs crates apps/mobile` that the relevant trees match.
GOAT 1 at bd37d35b33 uses the ordinary list query in
`packages/client-runtime/src/state/channels.ts:174-186`. The elected Hub proof is new to GOAT 2.

- `crates/goat2-host-ws/src/ws/cards_answer.rs:11-14,236-306` sends all bots even on resume.
  The remote branch can hold the cursor for two seconds per
  `crates/goat2-host-ws/src/ws/cards_feed.rs:250`.
- `crates/goat2-host-core/src/core/commands/ws_host/pool_status.rs:129-141` supplies the applied
  physical map and omits the remote main pointer on a direct Hub.
  `apps/mobile/src/features/goat-bot/mobilePoolOwner.ts:145-169` filters active, local profiles.
  It can accept a subset with a main, so the runtime must check every ID before returning.
- Keep this C3 change inside the runtime. Observe the existing status and shell subscriptions.
  Prove the initial active set with bounded, stream-specific provenance. Revalidate the owner,
  profile projection and thread identities on the list read. Leave general catch-up and the
  separate status and send readers in `packages/client-runtime/src/goat2/botMethods.ts:408-444,716-734`
  on their existing paths. Remove the list-specific wake to roll back.

Use a synthetic host, the real runtime, and a held catch-up frame. Check the package suite,
typecheck, discipline and ratchets. The parent owns native verification and PR delivery.
