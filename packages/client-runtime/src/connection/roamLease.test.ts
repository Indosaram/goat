import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@goat2/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import {
  PEN_UPGRADE_JITTER,
  PEN_UPGRADE_SCHEDULE_MS,
  PEN_UPGRADE_TRIGGER_DELAY_MS,
  RESUME_PROBE_GRACE_MAX_MS,
  RESUME_PROBE_GRACE_MS,
  RESUME_SILENT_CUTOVER_MS,
} from "./connectedLease.ts";
import { makeEstablishmentGate } from "./establishmentGate.ts";
import { ConnectionBlockedError, Goat2PenConnectionTarget } from "./model.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import { PREPARED_CONNECTION, makeHarness, transient } from "./supervisorTestSupport.ts";

// Roam lease continuity (devlog 2026-12-14-roam-lease-continuity.md): each case fails on goat2 75f3f89691.

// discipline-allow: test-fixed-sleep a delay on Effect's virtual TestClock (a fake socket's dial or answer time); no child process or wall-clock deadline
const virtualDelay = (duration: Duration.Input) => Effect.sleep(duration);
const ms = (value: number) => Duration.millis(value);
/** Lets the fibers a signal woke start (and register their timers) before virtual time moves. */
const settle = Effect.gen(function* () {
  for (let turn = 0; turn < 100; turn++) yield* Effect.yieldNow;
});

const PEN_TARGET = new Goat2PenConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Studio",
  connectionId: "pen:node-1",
  nodeId: "node-1",
  noisePub: "pub",
  relays: ["wss://relay.example"],
  phoneKeyRef: "ref",
});
const PEN_PREPARED = { ...PREPARED_CONNECTION, target: PEN_TARGET };

const connectedPen = Effect.fn("RoamLeaseTest.connectedPen")(function* (
  options: Parameters<typeof makeHarness>[0],
  supervisorOptions?: EnvironmentSupervisor.EnvironmentSupervisorOptions,
) {
  const harness = yield* makeHarness({ ...options, prepare: () => Effect.succeed(PEN_PREPARED) });
  const supervisor = yield* EnvironmentSupervisor.make(
    { target: PEN_TARGET, profile: Option.none(), enabled: true },
    { initiallyDesired: true, ...supervisorOptions },
  ).pipe(Effect.provide(harness.dependencies));
  yield* TestClock.adjust("0 millis");
  expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe("connected");
  // What subscribers see: every state as phase:generation, every session by number (0 for none).
  const seen: string[] = [];
  yield* SubscriptionRef.changes(supervisor.state).pipe(
    Stream.runForEach((state) => Effect.sync(() => void seen.push(`${state.phase}:${state.generation}`))),
    Effect.forkScoped,
  );
  const sessions: number[] = [];
  yield* SubscriptionRef.changes(supervisor.session).pipe(
    Stream.runForEach((session) =>
      Effect.sync(() => void sessions.push(Option.isSome(session) ? (harness.sessionNumber(session.value) ?? -1) : 0)),
    ),
    Effect.forkScoped,
  );
  return { ...harness, supervisor, seen, sessions };
});

const openSessions = (h: { sessionCount: Ref.Ref<number>; releaseCount: Ref.Ref<number> }) =>
  Effect.gen(function* () {
    return (yield* Ref.get(h.sessionCount)) - (yield* Ref.get(h.releaseCount));
  });
const state = (h: { supervisor: EnvironmentSupervisor.EnvironmentSupervisor["Service"] }) =>
  SubscriptionRef.get(h.supervisor.state);
const sessionNumber = (h: {
  supervisor: EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  sessionNumber: (session: never) => number | undefined;
}) =>
  SubscriptionRef.get(h.supervisor.session).pipe(
    Effect.map((session) => (Option.isSome(session) ? h.sessionNumber(session.value as never) : undefined)),
  );

describe("a won replacement takes over in place", () => {
  it.effect("no connecting state and no session gap between the dead socket and its replacement", () =>
    Effect.gen(function* () {
      const h = yield* connectedPen({
        probe: (session) => (session === 1 ? Effect.never : Effect.void),
        replacement: () => virtualDelay("300 millis"),
      });
      yield* h.wake("application-active-long");
      yield* settle;
      yield* TestClock.adjust(ms(RESUME_PROBE_GRACE_MS));
      yield* TestClock.adjust("300 millis");
      expect(yield* state(h)).toMatchObject({ phase: "connected", generation: 2 });
      // Before: connected:1 -> connecting:2 -> connected:2, and session 1 -> none -> 2.
      expect(h.seen).toEqual(["connected:1", "connected:2"]);
      expect(h.sessions).toEqual([1, 2]);
      expect(yield* openSessions(h)).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("is adopted at once while other machines' dials hold every setup slot", () =>
    Effect.gen(function* () {
      const gate = makeEstablishmentGate({ slots: 1, holdLimit: "5 seconds" });
      const h = yield* connectedPen(
        {
          probe: (session) => (session === 1 ? Effect.never : Effect.void),
          replacement: () => virtualDelay("300 millis"),
        },
        { establishmentSlot: gate("direct") },
      );
      // Another machine's cold dial takes the only slot and keeps it (up to the 5 s hold limit).
      yield* Effect.scoped(gate("proxied")(Effect.never).pipe(Effect.andThen(Effect.never))).pipe(Effect.forkScoped);
      yield* TestClock.adjust("0 millis");
      yield* h.wake("network-changed");
      yield* settle;
      yield* TestClock.adjust(ms(RESUME_PROBE_GRACE_MS + 300));
      // Before: the authenticated replacement queued for the slot and the machine showed connecting for 5 s.
      expect(yield* state(h)).toMatchObject({ phase: "connected", generation: 2 });
      expect(h.seen).toEqual(["connected:1", "connected:2"]);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("a disconnect while the replacement dials leaves no session, no socket and no later adoption", () =>
    Effect.gen(function* () {
      const h = yield* connectedPen({
        probe: (session) => (session === 1 ? Effect.never : Effect.void),
        replacement: () => virtualDelay("300 millis"),
      });
      yield* h.wake("application-active-long");
      yield* settle;
      yield* TestClock.adjust(ms(RESUME_PROBE_GRACE_MS + 100));
      yield* h.supervisor.disconnect;
      yield* TestClock.adjust("1 second");
      expect((yield* state(h)).phase).toBe("available");
      expect(yield* sessionNumber(h)).toBeUndefined();
      expect(yield* openSessions(h)).toBe(0);
      expect(h.sessions.at(-1)).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("a direct upgrade session that closes while the relay one is busy is never handed over", () =>
    Effect.gen(function* () {
      let busy = true;
      let frames = 0;
      const h = yield* connectedPen({
        penPath: (session) => (session === 1 ? "relay" : "direct"),
        upgrade: () => Effect.void,
        awaitingReply: Effect.sync(() => busy),
        // Replies keep arriving: the pending request is answered, so no request race starts.
        inboundFrames: Effect.sync(() => ++frames),
      });
      const firstProbe = Math.round(PEN_UPGRADE_SCHEDULE_MS[0] * (1 + PEN_UPGRADE_JITTER));
      yield* TestClock.adjust(ms(firstProbe));
      expect(yield* Ref.get(h.upgradeCount)).toBe(1);
      // The direct session waits for the relay session to go idle, and closes meanwhile.
      yield* TestClock.adjust("1 second");
      yield* h.closeSession(2);
      busy = false;
      yield* TestClock.adjust("1 second");
      // Before: the closed session was handed over, then the lease that adopted it ended and redialed.
      expect(yield* state(h)).toMatchObject({ phase: "connected", generation: 1 });
      expect(yield* sessionNumber(h)).toBe(1);
      expect(yield* Ref.get(h.prepareCount)).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
});

describe("path events during a resume race", () => {
  it.effect("network back online, then the wakeup of the same move, dial one replacement", () =>
    Effect.gen(function* () {
      const h = yield* connectedPen({
        probe: (session) => (session === 1 ? Effect.never : Effect.void),
        replacement: () => virtualDelay("800 millis"),
      });
      yield* h.setNetworkStatus("offline");
      yield* settle;
      yield* TestClock.adjust("1 second");
      yield* h.setNetworkStatus("online");
      yield* settle;
      yield* TestClock.adjust(ms(RESUME_PROBE_GRACE_MS + 250));
      expect(yield* Ref.get(h.replacementCount)).toBe(1);
      // The platform sends network-changed once the tunnel eviction settled.
      yield* h.wake("network-changed");
      yield* settle;
      yield* TestClock.adjust("1 second");
      // Before: the wakeup killed the dial and started over (two dials, live 400 ms later).
      expect(yield* Ref.get(h.replacementCount)).toBe(1);
      expect(yield* state(h)).toMatchObject({ phase: "connected", generation: 2 });
      expect(yield* openSessions(h)).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("a burst of duplicate network-changed wakeups does not starve the replacement dial", () =>
    Effect.gen(function* () {
      const h = yield* connectedPen({
        probe: (session) => (session === 1 ? Effect.never : Effect.void),
        replacement: () => virtualDelay("400 millis"),
      });
      yield* h.wake("network-changed");
      yield* settle;
      for (let event = 0; event < 10; event++) {
        yield* TestClock.adjust("200 millis");
        yield* h.wake("network-changed");
      yield* settle;
      }
      // Before: every wakeup killed the dial in flight; ten dials, none live until the burst ended.
      expect(yield* Ref.get(h.replacementCount)).toBe(1);
      expect(yield* state(h)).toMatchObject({ phase: "connected", generation: 2 });
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("a dial hanging on the path that moved restarts once, the cutover after the first later event", () =>
    Effect.gen(function* () {
      const h = yield* connectedPen({
        probe: (session) => (session === 1 ? Effect.never : Effect.void),
        replacement: (n) => (n === 1 ? Effect.never : virtualDelay("300 millis")),
      });
      yield* h.wake("network-changed");
      yield* settle;
      yield* TestClock.adjust("500 millis");
      // Later path events every 500 ms do not move the restart deadline.
      for (let event = 0; event < 8; event++) {
        yield* h.wake("network-changed");
      yield* settle;
        yield* TestClock.adjust("500 millis");
        if (event === 3) expect(yield* Ref.get(h.replacementCount)).toBe(1);
      }
      expect(yield* Ref.get(h.replacementCount)).toBe(2);
      expect(yield* state(h)).toMatchObject({ phase: "connected", generation: 2 });
      expect(yield* Ref.get(h.maxOpenSessions)).toBeLessThanOrEqual(2);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("an answer older than a later path event is confirmed by a probe sent after it", () =>
    Effect.gen(function* () {
      let probes = 0;
      const h = yield* connectedPen({
        // The first wake probe's reply was already on its way; the socket died with the second move.
        probe: (session) =>
          session === 1
            ? Effect.suspend(() => (++probes === 1 ? virtualDelay("600 millis") : Effect.never))
            : Effect.void,
        replacement: (n) => (n === 1 ? virtualDelay("5 seconds") : virtualDelay("300 millis")),
      });
      yield* h.wake("network-changed");
      yield* settle;
      yield* TestClock.adjust("300 millis");
      yield* h.wake("network-changed");
      yield* settle;
      yield* TestClock.adjust("300 millis");
      // The late answer does not settle the race: a fresh probe goes out, stays silent, and a replacement takes over
      // (after the grace that answer taught, capped at RESUME_PROBE_GRACE_MAX_MS).
      expect(probes).toBe(2);
      yield* TestClock.adjust(ms(RESUME_PROBE_GRACE_MAX_MS));
      yield* TestClock.adjust("300 millis");
      expect(yield* state(h)).toMatchObject({ phase: "connected", generation: 2 });
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
});

describe("evidence that the old socket works", () => {
  it.effect("a streaming socket whose probe reply waits behind its frames gets no replacement beside it", () =>
    Effect.gen(function* () {
      let frames = 0;
      const h = yield* connectedPen({
        probe: (session) => (session === 1 ? virtualDelay("500 millis") : Effect.void),
        replacement: () => virtualDelay("300 millis"),
        inboundFrames: Effect.sync(() => ++frames),
      });
      yield* h.wake("network-changed");
      yield* settle;
      yield* TestClock.adjust("3 seconds");
      // Before: a replacement dialed at 150 ms and was thrown away when the reply came at 500 ms.
      expect(yield* Ref.get(h.replacementCount)).toBe(0);
      expect(yield* state(h)).toMatchObject({ phase: "connected", generation: 1 });
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("frames without a probe reply still dial a replacement by the wake cutover", () =>
    Effect.gen(function* () {
      let frames = 0;
      const h = yield* connectedPen({
        probe: (session) => (session === 1 ? Effect.never : Effect.void),
        replacement: () => virtualDelay("300 millis"),
        inboundFrames: Effect.sync(() => ++frames),
      });
      yield* h.wake("network-changed");
      yield* settle;
      yield* TestClock.adjust(ms(RESUME_SILENT_CUTOVER_MS));
      expect(yield* Ref.get(h.replacementCount)).toBe(1);
      yield* TestClock.adjust("300 millis");
      expect(yield* state(h)).toMatchObject({ phase: "connected", generation: 2 });
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("a relay socket that answered in 220 ms is not raced on the next wake, and a dead one still is", () =>
    Effect.gen(function* () {
      let dead = false;
      const h = yield* connectedPen({
        penPath: () => "relay",
        probe: (session) =>
          session === 1 ? Effect.suspend(() => (dead ? Effect.never : virtualDelay("220 millis"))) : Effect.void,
        replacement: () => virtualDelay("1 second"),
      });
      // First wake: nothing learned yet, so a replacement dials at 150 ms and closes when the reply comes.
      yield* h.wake("network-changed");
      yield* settle;
      yield* TestClock.adjust("2 seconds");
      expect(yield* Ref.get(h.replacementCount)).toBe(1);
      yield* TestClock.adjust(ms(PEN_UPGRADE_TRIGGER_DELAY_MS * 2));
      // Second wake: the grace is twice the 220 ms answer, so the reply lands before any dial.
      yield* h.wake("network-changed");
      yield* settle;
      yield* TestClock.adjust("2 seconds");
      // Before: a second thrown-away dial.
      expect(yield* Ref.get(h.replacementCount)).toBe(1);
      expect(yield* state(h)).toMatchObject({ phase: "connected", generation: 1 });
      // The socket dies: the replacement dials once the learned grace passed, well inside the 1 s cap.
      dead = true;
      yield* h.wake("network-changed");
      yield* settle;
      yield* TestClock.adjust(ms(440));
      expect(yield* Ref.get(h.replacementCount)).toBe(2);
      yield* TestClock.adjust("1 second");
      expect(yield* state(h)).toMatchObject({ phase: "connected", generation: 2 });
      expect(440).toBeLessThanOrEqual(RESUME_PROBE_GRACE_MAX_MS);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
});

describe("a short offline", () => {
  const blip = (options: Parameters<typeof makeHarness>[0] = {}) => {
    let offline = false;
    return {
      setOffline: (value: boolean) => {
        offline = value;
      },
      options: {
        probe: (session: number) =>
          session === 1 ? Effect.suspend(() => (offline ? Effect.never : Effect.void)) : Effect.void,
        replacement: () => virtualDelay("300 millis"),
        ...options,
      },
    };
  };

  it.effect("a socket that survives a 5 s offline is kept: offline shown, then live again with no dial", () =>
    Effect.gen(function* () {
      const network = blip();
      const h = yield* connectedPen(network.options);
      network.setOffline(true);
      yield* h.setNetworkStatus("offline");
      yield* settle;
      yield* TestClock.adjust("3 seconds");
      expect((yield* state(h)).phase).toBe("offline");
      expect(yield* sessionNumber(h)).toBe(1);
      yield* TestClock.adjust("2 seconds");
      network.setOffline(false);
      yield* h.setNetworkStatus("online");
      yield* settle;
      yield* h.wake("network-changed");
      yield* settle;
      yield* TestClock.adjust("1 second");
      // Before: the lease ended at 3 s (session none) and the return dialed a fresh session (generation 2).
      expect(yield* state(h)).toMatchObject({ phase: "connected", generation: 1 });
      expect(yield* Ref.get(h.sessionCount)).toBe(1);
      expect(h.sessions).toEqual([1]);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("a host truly gone after the offline is shown as failing, never connected", () =>
    Effect.gen(function* () {
      const h = yield* connectedPen({
        probe: (session) => (session === 1 ? Effect.never : Effect.void),
        // Every new socket fails: the host is gone.
        ready: (session) => (session === 1 ? Effect.void : Effect.fail(transient("Host unreachable."))),
        replacement: () => Effect.void,
      });
      yield* h.setNetworkStatus("offline");
      yield* settle;
      yield* TestClock.adjust("3 seconds");
      expect((yield* state(h)).phase).toBe("offline");
      yield* h.setNetworkStatus("online");
      yield* settle;
      yield* TestClock.adjust(ms(RESUME_SILENT_CUTOVER_MS + 500));
      const failing = yield* state(h);
      expect(["connecting", "backoff"]).toContain(failing.phase);
      expect(yield* sessionNumber(h)).toBeUndefined();
      expect(yield* openSessions(h)).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("a parked socket the host closes as revoked is blocked, with no session left", () =>
    Effect.gen(function* () {
      const network = blip();
      const h = yield* connectedPen(network.options);
      network.setOffline(true);
      yield* h.setNetworkStatus("offline");
      yield* settle;
      yield* TestClock.adjust("3 seconds");
      yield* h.closeSession(
        1,
        new ConnectionBlockedError({ reason: "authentication", hop: "server", detail: "Pairing revoked." }),
      );
      yield* TestClock.adjust("1 second");
      expect((yield* state(h)).phase).toBe("blocked");
      expect(yield* sessionNumber(h)).toBeUndefined();
      expect(yield* openSessions(h)).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("a disconnect while parked leaves no session and no socket; a retry dials at once", () =>
    Effect.gen(function* () {
      const network = blip();
      const h = yield* connectedPen(network.options);
      network.setOffline(true);
      yield* h.setNetworkStatus("offline");
      yield* settle;
      yield* TestClock.adjust("3 seconds");
      // Retry while parked: dial now (offline ignored), the parked socket goes.
      yield* h.supervisor.retryNow;
      yield* TestClock.adjust("1 second");
      expect(yield* Ref.get(h.prepareCount)).toBe(2);
      yield* h.supervisor.disconnect;
      yield* TestClock.adjust("1 second");
      expect((yield* state(h)).phase).toBe("available");
      expect(yield* sessionNumber(h)).toBeUndefined();
      expect(yield* openSessions(h)).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
});

describe("upgrade probes", () => {
  it.effect("a foreground return after a probe landed on a relay again dials no other; a path event does", () =>
    Effect.gen(function* () {
      const h = yield* connectedPen({ penPath: () => "relay", upgrade: () => Effect.void });
      const firstProbe = Math.round(PEN_UPGRADE_SCHEDULE_MS[0] * (1 + PEN_UPGRADE_JITTER));
      yield* TestClock.adjust(ms(firstProbe + 1_000));
      expect(yield* Ref.get(h.upgradeCount)).toBe(1);
      yield* h.wake("application-active-probe");
      yield* settle;
      yield* TestClock.adjust(ms(firstProbe + 1_000));
      // Before: the return started the schedule over and dialed again 36 s later on the same path.
      expect(yield* Ref.get(h.upgradeCount)).toBe(1);
      yield* h.wake("network-changed");
      yield* settle;
      yield* TestClock.adjust(ms(PEN_UPGRADE_TRIGGER_DELAY_MS * 2));
      expect(yield* Ref.get(h.upgradeCount)).toBe(2);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
});
