import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { roamEventCount, roamScript, runRoamSimulation, type RoamMetrics } from "./roamSimulation.testkit.ts";

const SEEDS = [1, 2, 3, 4] as const;

/**
 * The same scripts on goat2 75f3f89691 (before the roam lease continuity fixes), by seed. Every number is the
 * simulator's own classification, unchanged since; devlog 2026-12-14-roam-lease-continuity.md has the full table.
 */
const BASELINE = {
  dials: [83, 84, 84, 90],
  wastedDials: [48, 50, 53, 56],
  replacementsBesideHealthy: [42, 35, 37, 39],
  avoidableReconnects: [34, 33, 30, 33],
  sessionGaps: [34, 33, 30, 33],
  zeroDurationDrops: [28, 24, 24, 31],
  recoveryP95Ms: [2196, 2117, 2402, 2582],
  falseConnectedMs: [27400, 28600, 35600, 41000],
} as const;

const sum = (values: ReadonlyArray<number>) => values.reduce((total, value) => total + value, 0);

describe("Wi-Fi <-> cellular roam simulation", () => {
  it("each script drives 100+ supervisor events", () => {
    for (const seed of SEEDS) expect(roamEventCount(roamScript(seed, 55)), String(seed)).toBeGreaterThanOrEqual(100);
  });

  it.effect(
    "10x fewer avoidable reconnects, half the dials, no slower recovery and no more false connected time",
    () =>
      Effect.gen(function* () {
        const all: RoamMetrics[] = [];
        for (const seed of SEEDS) all.push(yield* Effect.scoped(runRoamSimulation(seed)));
        const keys = Object.keys(all[0]!) as Array<keyof RoamMetrics>;
        console.info(keys.map((key) => key.padEnd(26) + all.map((m) => String(m[key]).padStart(7)).join(" ")).join("\n"));
        const total = (key: keyof typeof BASELINE) => sum(all.map((metrics) => metrics[key]));
        expect(total("avoidableReconnects")).toBeLessThanOrEqual(sum(BASELINE.avoidableReconnects) / 10);
        expect(total("sessionGaps")).toBeLessThanOrEqual(sum(BASELINE.sessionGaps) / 10);
        expect(total("zeroDurationDrops")).toBeLessThanOrEqual(sum(BASELINE.zeroDurationDrops) / 10);
        expect(total("dials")).toBeLessThanOrEqual(sum(BASELINE.dials) * 0.6);
        expect(total("wastedDials")).toBeLessThanOrEqual(sum(BASELINE.wastedDials) * 0.5);
        expect(total("replacementsBesideHealthy")).toBeLessThanOrEqual(sum(BASELINE.replacementsBesideHealthy) / 10);
        expect(total("falseConnectedMs")).toBeLessThanOrEqual(sum(BASELINE.falseConnectedMs));
        all.forEach((metrics, index) => {
          expect(metrics.unrecovered, String(metrics.seed)).toBe(0);
          expect(metrics.recoveryP95Ms, String(metrics.seed)).toBeLessThanOrEqual(BASELINE.recoveryP95Ms[index]!);
        });
      }).pipe(Effect.provide(TestClock.layer())),
    120_000,
  );
});
