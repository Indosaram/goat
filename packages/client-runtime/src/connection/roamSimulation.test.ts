import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { roamScript, runRoamSimulation, type RoamMetrics } from "./roamSimulation.testkit.ts";

const SEEDS = [1, 2, 3, 4] as const;

describe("Wi-Fi <-> cellular roam simulation", () => {
  it("each script drives 100+ supervisor events", () => {
    for (const seed of SEEDS) {
      const events = roamScript(seed, 55).filter((step) => step.action._tag === "Wake" || step.action._tag === "Net");
      expect(events.length, String(seed)).toBeGreaterThanOrEqual(100);
    }
  });

  it.effect("metrics", () =>
    Effect.gen(function* () {
      const all: RoamMetrics[] = [];
      for (const seed of SEEDS) all.push(yield* Effect.scoped(runRoamSimulation(seed)));
      const keys = Object.keys(all[0]!) as Array<keyof RoamMetrics>;
      console.info(keys.map((key) => `${key.padEnd(22)} ${all.map((m) => String(m[key]).padStart(7)).join(" ")}`).join("\n"));
    }).pipe(Effect.provide(TestClock.layer())),
    120_000,
  );
});
