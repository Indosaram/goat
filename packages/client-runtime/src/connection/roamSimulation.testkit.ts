import * as Clock from "effect/Clock";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { EnvironmentId } from "@goat2/contracts";

import { Goat2PenConnectionTarget } from "./model.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import { PREPARED_CONNECTION, makeHarness, transient } from "./supervisorTestSupport.ts";
import type * as ConnectionWakeups from "./wakeups.ts";

// A deterministic Wi-Fi <-> cellular roam on the real supervisor and lease monitor (TestClock, fake Pen driver).
// Sockets live on an interface: one on a Wi-Fi the phone left is dead (silent, no close event until the 90 s
// silence watchdog), one on cellular stays alive after the phone joins Wi-Fi, and a Wi-Fi blip of a few seconds
// keeps its sockets. Wi-Fi sessions are direct, cellular ones ride the relay. Each script mixes handoffs through
// a brief offline, handoffs without one, returns to Wi-Fi, blips, short and long foreground returns (some after a
// roam while away, with the network change and the foreground wake landing together), duplicate network-changed
// wakeups and VPN noise, half of it while a Bot answer streams on the socket.

// discipline-allow: test-fixed-sleep a delay on Effect's virtual TestClock (a fake socket's dial or answer time); no child process or wall-clock deadline
const virtualDelay = (duration: Duration.Input) => Effect.sleep(duration);

type Iface = "wifi" | "cellular";

interface SimSession {
  readonly iface: Iface;
  dead: boolean;
  deadAt: number;
  frames: number;
  current: boolean;
}

export interface RoamMetrics {
  readonly seed: number;
  /** Signals the supervisor saw: connectivity changes plus wakeups. */
  readonly events: number;
  /** Every socket the client opened: full dials, resume-race replacements and upgrade probes. */
  readonly dials: number;
  readonly fullDials: number;
  readonly replacementDials: number;
  readonly upgradeDials: number;
  /** Sockets opened that never carried the session. */
  readonly wastedDials: number;
  /** Replacement dials opened while the session's own socket still worked. */
  readonly replacementsBesideHealthy: number;
  /** Replacement and upgrade dials that never carried the session. */
  readonly wastedReplacements: number;
  readonly wastedUpgrades: number;
  /** In-band probes sent to a socket that would have answered (a healthy socket, network up). */
  readonly healthyProbes: number;
  /** Times the state left "connected" while the client wanted the connection (connecting, offline or backoff shown). */
  readonly droppedReadyEpochs: number;
  /** Of those: an authenticated replacement was already in hand (back to connected at once, no dial). */
  readonly handoverDrops: number;
  /** Of those: the old socket still worked (a blip it survived, or a race lost to a slow answer). */
  readonly healthyDrops: number;
  /** Times the session went to none (every live subscription torn down until a new one). */
  readonly sessionGaps: number;
  /** The session moved to another socket. */
  readonly sessionSwaps: number;
  /** Of those: to a direct path from a relay one (an upgrade). */
  readonly upgradeSwaps: number;
  /** Of those: the old socket still worked and the new one is no better a path. */
  readonly healthySwaps: number;
  /**
   * Reconnects a working path could have spared, counted once per session swap: the old socket still worked (and the
   * new one is no upgrade), or the swap showed a disconnect although its replacement was already authenticated.
   */
  readonly avoidableReconnects: number;
  /** Recovery after the session's socket died, from the moment a network was there again (ms). */
  readonly recoveryP50Ms: number;
  readonly recoveryP95Ms: number;
  readonly recoveryMaxMs: number;
  readonly unrecovered: number;
  /** "connected" shown over a dead socket (ms, 200 ms resolution). */
  readonly falseConnectedMs: number;
  /** Not "connected" while a network was up (ms, 200 ms resolution). */
  readonly notConnectedOnlineMs: number;
}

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

const DIAL_MS: Record<Iface, number> = { wifi: 250, cellular: 900 };
const RTT_MS: Record<Iface, number> = { wifi: 40, cellular: 220 };
/** A streaming answer queues the probe's reply behind its frames. */
const STREAM_QUEUE_MS = 250;
const WATCHDOG_MS = 90_000;
const TICK_MS = 200;

function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

type Action =
  | { readonly _tag: "Kill"; readonly iface: Iface }
  | { readonly _tag: "Net"; readonly to: Iface | "offline" }
  | { readonly _tag: "Wake"; readonly reason: ConnectionWakeups.ConnectionWakeup }
  | { readonly _tag: "Stream"; readonly on: boolean };

interface Step {
  readonly at: number;
  readonly action: Action;
}

/** The scripted events for one seed: episodes 6-40 s apart. */
export function roamScript(seed: number, episodes: number): ReadonlyArray<Step> {
  const random = lcg(seed);
  const between = (low: number, high: number) => Math.round(low + random() * (high - low));
  const steps: Step[] = [];
  let at = 5_000;
  let net: Iface = "wifi";
  const push = (offset: number, action: Action) => steps.push({ at: at + offset, action });
  const networkChanged = (offset: number) => {
    push(offset, { _tag: "Wake", reason: "network-changed" });
    // A second path event for the same move (native monitor and expo-network, a debounced VPN re-read).
    if (random() < 0.35) push(offset + between(150, 1_200), { _tag: "Wake", reason: "network-changed" });
  };
  for (let episode = 0; episode < episodes; episode += 1) {
    push(0, { _tag: "Stream", on: random() < 0.5 });
    const roll = random();
    if (roll < 0.2 && net === "wifi") {
      // Walk out of Wi-Fi: a brief offline, then cellular.
      const gap = between(400, 2_500);
      push(1, { _tag: "Kill", iface: "wifi" });
      push(1, { _tag: "Net", to: "offline" });
      push(gap, { _tag: "Net", to: "cellular" });
      networkChanged(gap + between(100, 500));
      net = "cellular";
    } else if (roll < 0.35 && net === "wifi") {
      // Wi-Fi drops with cellular already up: the path changes without an offline.
      push(1, { _tag: "Kill", iface: "wifi" });
      push(1, { _tag: "Net", to: "cellular" });
      networkChanged(between(100, 500));
      net = "cellular";
    } else if (roll < 0.5 && net === "cellular") {
      // Back on Wi-Fi: the cellular socket keeps working.
      push(1, { _tag: "Net", to: "wifi" });
      networkChanged(between(100, 500));
      net = "wifi";
    } else if (roll < 0.6) {
      // A blip on the same network (an elevator, a weak access point): the socket survives it.
      const gap = between(1_000, 6_000);
      push(1, { _tag: "Net", to: "offline" });
      push(gap, { _tag: "Net", to: net });
      networkChanged(gap + between(100, 500));
    } else if (roll < 0.72) {
      push(1, { _tag: "Wake", reason: "application-active-probe" });
    } else if (roll < 0.88) {
      // A return after 10 s+; sometimes the phone roamed while away and both wakeups land together.
      if (random() < 0.45) {
        const to: Iface = net === "wifi" ? "cellular" : "wifi";
        if (net === "wifi") push(1, { _tag: "Kill", iface: "wifi" });
        else push(1, { _tag: "Kill", iface: "cellular" });
        push(1, { _tag: "Net", to });
        net = to;
        if (random() < 0.5) {
          push(2, { _tag: "Wake", reason: "network-changed" });
          push(2 + between(0, 400), { _tag: "Wake", reason: "application-active-long" });
        } else {
          push(2, { _tag: "Wake", reason: "application-active-long" });
          networkChanged(2 + between(0, 400));
        }
      } else {
        push(1, { _tag: "Wake", reason: "application-active-long" });
      }
    } else {
      // VPN or Tailscale noise: a network-changed wakeup with the same working path.
      networkChanged(1);
    }
    at += between(6_000, 40_000);
  }
  return steps.sort((left, right) => left.at - right.at);
}

const percentile = (values: ReadonlyArray<number>, share: number) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]!;
};

/** Runs one script on the real supervisor; needs TestClock. */
export const runRoamSimulation = Effect.fn("RoamSimulation.run")(function* (
  seed: number,
  episodes = 55,
  trace?: (line: string) => void,
) {
  const sessions = new Map<number, SimSession>();
  const sim = { net: "wifi" as Iface | "offline", lastIface: "wifi" as Iface, streaming: false };
  let healthyProbes = 0;
  let replacementsBesideHealthy = 0;
  let lastOpened = 0;
  const kinds = new Map<number, "replacement" | "upgrade">();
  let currentForDials: number | undefined;
  const alive = (number: number | undefined) => {
    const session = number === undefined ? undefined : sessions.get(number);
    return session !== undefined && !session.dead;
  };
  const harness = yield* makeHarness({
    prepare: () => Effect.succeed(PEN_PREPARED),
    onSessionOpened: (number) => {
      lastOpened = number;
      sessions.set(number, {
        iface: sim.net === "offline" ? sim.lastIface : sim.net,
        dead: false,
        deadAt: 0,
        frames: 0,
        current: false,
      });
    },
    // A dial: fails at once without a network, takes its path's connect time, and stalls on an interface that died.
    ready: (number) =>
      Effect.suspend(() => {
        const session = sessions.get(number)!;
        if (sim.net === "offline") return Effect.fail(transient("No network."));
        return virtualDelay(DIAL_MS[session.iface]).pipe(
          Effect.andThen(Effect.suspend(() => (session.dead ? Effect.never : Effect.void))),
        );
      }),
    probe: (number) =>
      Effect.suspend(() => {
        const session = sessions.get(number)!;
        if (session.dead || sim.net === "offline") return Effect.never;
        healthyProbes += 1;
        return virtualDelay(RTT_MS[session.iface] + (sim.streaming ? STREAM_QUEUE_MS : 0));
      }),
    inboundFramesFor: (number) => Effect.sync(() => sessions.get(number)!.frames),
    awaitingReplyFor: () => Effect.sync(() => sim.streaming),
    penPath: (number) => (sessions.get(number)?.iface === "wifi" ? "direct" : "relay"),
    replacement: () =>
      Effect.sync(() => {
        kinds.set(lastOpened, "replacement");
        if (alive(currentForDials)) replacementsBesideHealthy += 1;
      }),
    upgrade: () => Effect.sync(() => void kinds.set(lastOpened, "upgrade")),
  });
  const supervisor = yield* EnvironmentSupervisor.make(
    { target: PEN_TARGET, profile: Option.none(), enabled: true },
    { initiallyDesired: true },
  ).pipe(Effect.provide(harness.dependencies));
  yield* TestClock.adjust("1 second");
  if ((yield* SubscriptionRef.get(supervisor.state)).phase !== "connected") {
    return yield* Effect.die(new Error("The simulated machine did not connect."));
  }

  const currentNumber = SubscriptionRef.get(supervisor.session).pipe(
    Effect.map((session) => (Option.isSome(session) ? harness.sessionNumber(session.value) : undefined)),
  );
  let phase = (yield* SubscriptionRef.get(supervisor.state)).phase;
  let lastSession = yield* currentNumber;
  /** Sessions that carried the connection at some point; every other socket opened was a wasted dial. */
  const carried = new Set<number>();
  if (lastSession !== undefined) {
    sessions.get(lastSession)!.current = true;
    carried.add(lastSession);
  }
  currentForDials = lastSession;
  let droppedReadyEpochs = 0;
  let healthyDrops = 0;
  let handoverDrops = 0;
  let sessionGaps = 0;
  let sessionSwaps = 0;
  let upgradeSwaps = 0;
  let healthySwaps = 0;
  let avoidableReconnects = 0;
  /** The swap in progress: whether it is avoidable on its own and whether a drop already counted it. */
  let swapAt: { readonly at: number; avoidable: boolean } | undefined;
  let falseConnectedMs = 0;
  let notConnectedOnlineMs = 0;
  const recoveries: number[] = [];
  let pendingDrop:
    | { readonly at: number; readonly opened: number; readonly oldAlive: boolean; readonly online: boolean }
    | undefined;
  /** The current session's socket died: start (once a network is there) is when recovery is measured from. */
  let pendingRecovery: { start: number | undefined } | undefined;

  /** The last drop came back to connected at this instant without a dial (the state event ran first). */
  let lastHandoverAt = -1;
  const lastDropHandover = (now: number) => lastHandoverAt === now;
  const resolveRecovery = Effect.gen(function* () {
    if (pendingRecovery === undefined || phase !== "connected") return;
    if (!alive(yield* currentNumber)) return;
    const now = yield* Clock.currentTimeMillis;
    recoveries.push(now - (pendingRecovery.start ?? now));
    pendingRecovery = undefined;
  });

  yield* SubscriptionRef.changes(supervisor.state).pipe(
    Stream.runForEach((state) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const opened = yield* Ref.get(harness.sessionCount);
        if (phase === "connected" && state.phase !== "connected" && state.desired) {
          droppedReadyEpochs += 1;
          pendingDrop = { at: now, opened, oldAlive: alive(lastSession), online: sim.net !== "offline" };
        }
        if (state.phase === "connected" && pendingDrop !== undefined) {
          const handover = pendingDrop.at === now && pendingDrop.opened === opened;
          if (handover) {
            handoverDrops += 1;
            lastHandoverAt = now;
          }
          if (pendingDrop.oldAlive) healthyDrops += 1;
          // A drop shown although the replacement was in hand: avoidable, once per swap.
          if (handover && swapAt !== undefined && swapAt.at === now && !swapAt.avoidable) {
            swapAt.avoidable = true;
            avoidableReconnects += 1;
          }
          pendingDrop = undefined;
        }
        phase = state.phase;
        yield* resolveRecovery;
      }),
    ),
    Effect.forkChild,
  );
  yield* SubscriptionRef.changes(supervisor.session).pipe(
    Stream.runForEach((session) =>
      Effect.gen(function* () {
        if (Option.isNone(session)) {
          if (lastSession !== undefined && sessions.get(lastSession)?.current === true) sessionGaps += 1;
          if (lastSession !== undefined) sessions.get(lastSession)!.current = false;
          return;
        }
        const number = harness.sessionNumber(session.value);
        if (number === undefined || number === lastSession) return;
        const previous = lastSession === undefined ? undefined : sessions.get(lastSession);
        const next = sessions.get(number)!;
        const better = previous?.iface === "cellular" && next.iface === "wifi";
        if (previous !== undefined) {
          const now = yield* Clock.currentTimeMillis;
          sessionSwaps += 1;
          if (better) upgradeSwaps += 1;
          const healthy = !previous.dead && !better;
          if (healthy) {
            healthySwaps += 1;
            avoidableReconnects += 1;
          }
          // A drop counted before this swap (same instant, no dial) makes it avoidable too.
          swapAt = { at: now, avoidable: healthy };
          if (!healthy && pendingDrop === undefined && phase === "connected" && lastDropHandover(now)) {
            swapAt.avoidable = true;
            avoidableReconnects += 1;
          }
        }
        if (previous !== undefined) previous.current = false;
        next.current = true;
        carried.add(number);
        lastSession = number;
        currentForDials = number;
        yield* resolveRecovery;
      }),
    ),
    Effect.forkChild,
  );
  // Streamed frames, the silence watchdog and the truth samples, every 200 ms.
  yield* Effect.gen(function* () {
    for (;;) {
      yield* virtualDelay(TICK_MS);
      const now = yield* Clock.currentTimeMillis;
      for (const [number, session] of sessions) {
        if (!session.dead && sim.net !== "offline" && sim.streaming) session.frames += 1;
        if (session.dead && session.deadAt > 0 && now - session.deadAt >= WATCHDOG_MS) {
          session.deadAt = 0;
          yield* harness.closeSession(number, transient("Silence timeout."));
        }
      }
      const current = yield* currentNumber;
      if (phase === "connected" && current !== undefined && !alive(current)) falseConnectedMs += TICK_MS;
      if (phase !== "connected" && sim.net !== "offline") notConnectedOnlineMs += TICK_MS;
    }
  }).pipe(Effect.forkChild);

  const origin = yield* Clock.currentTimeMillis;
  let events = 0;
  let clock = origin;
  for (const step of roamScript(seed, episodes)) {
    const at = origin + step.at;
    if (at > clock) {
      yield* TestClock.adjust(at - clock);
      clock = at;
    }
    const action = step.action;
    if (trace !== undefined) {
      const state = yield* SubscriptionRef.get(supervisor.state);
      trace(`${clock} ${JSON.stringify(action)} phase=${state.phase} gen=${state.generation} session=${String(yield* currentNumber)} net=${sim.net} opened=${yield* Ref.get(harness.sessionCount)}`);
    }
    switch (action._tag) {
      case "Kill": {
        const current = yield* currentNumber;
        for (const [number, session] of sessions) {
          if (session.iface !== action.iface || session.dead) continue;
          session.dead = true;
          session.deadAt = clock;
          if (number === current && pendingRecovery === undefined) {
            pendingRecovery = { start: sim.net === "offline" ? undefined : clock };
          }
        }
        break;
      }
      case "Net": {
        const before = sim.net;
        sim.net = action.to;
        if (action.to !== "offline") {
          sim.lastIface = action.to;
          if (pendingRecovery !== undefined && pendingRecovery.start === undefined) pendingRecovery.start = clock;
        }
        const status = action.to === "offline" ? "offline" : "online";
        if ((before === "offline") !== (action.to === "offline")) {
          events += 1;
          yield* harness.setNetworkStatus(status);
        }
        break;
      }
      case "Wake":
        events += 1;
        yield* harness.wake(action.reason);
        break;
      case "Stream":
        sim.streaming = action.on;
        break;
    }
    // Fibers woken by the step run before the next one.
    yield* TestClock.adjust(0);
  }
  yield* TestClock.adjust("2 minutes");

  const opened = yield* Ref.get(harness.sessionCount);
  return {
    seed,
    events,
    dials: opened,
    fullDials: yield* Ref.get(harness.prepareCount),
    replacementDials: yield* Ref.get(harness.replacementCount),
    upgradeDials: yield* Ref.get(harness.upgradeCount),
    wastedDials: opened - carried.size,
    replacementsBesideHealthy,
    wastedReplacements: [...kinds].filter(([number, kind]) => kind === "replacement" && !carried.has(number)).length,
    wastedUpgrades: [...kinds].filter(([number, kind]) => kind === "upgrade" && !carried.has(number)).length,
    healthyProbes,
    droppedReadyEpochs,
    handoverDrops,
    healthyDrops,
    sessionGaps,
    sessionSwaps,
    upgradeSwaps,
    healthySwaps,
    avoidableReconnects,
    recoveryP50Ms: percentile(recoveries, 0.5),
    recoveryP95Ms: percentile(recoveries, 0.95),
    recoveryMaxMs: recoveries.length === 0 ? 0 : Math.max(...recoveries),
    unrecovered: pendingRecovery === undefined ? 0 : 1,
    falseConnectedMs,
    notConnectedOnlineMs,
  } satisfies RoamMetrics;
});
