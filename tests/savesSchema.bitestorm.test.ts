import { describe, expect, it } from "vitest";
import {
  BITESTORM_PROGRESS_V1,
  BITESTORM_STATS_V1,
  findDeniedKey,
  payloadSchemas,
  resolveSaveGame,
  validatePayload,
} from "../src/saves-schema/index";

const progress = {
  stars: { "1-1": 7, "5-10": 3, "8-10": 1 },
  best: {
    "1-1": { b: 42000, c: 12500 },
    "5-10": { b: 1_000_000_000, c: 100_000 },
    "8-10": { b: 0, c: 0 },
  },
  career: 500_000,
};

const stats = {
  build: 104,
  first: "2026-09-01",
  last: "2026-09-20",
  played: 3600,
  runs: { started: 25, cleared: 18, failed: 7 },
  eaten: { minnow: 140, crab2: 12 },
  lost: { shark: 4, mine01: 3 },
  stages: {
    "1-1": { n: 5, c: 5, d: 0, t: 92, f: 1 },
    "8-10": { n: 3, c: 1, d: 2 },
  },
  boss: {
    "1-10": { hits: 14 },
    "5-10": { hits: 0 },
  },
  style: {
    dash: 88,
    stun: 19,
    pop: 45,
    pearl: 11,
    starfish: 6,
    shield: 9,
    tier: 4,
    chain: 15,
    big: "leviathan",
  },
};

describe("Bitestorm save registry and schemas", () => {
  it("registers progress and stats at schema version 1", () => {
    expect(resolveSaveGame("bitestorm")).toEqual({
      slug: "bitestorm",
      slots: ["progress", "stats"],
      schemaVersion: 1,
    });
    expect(payloadSchemas.bitestorm?.[1]).toEqual({
      progress: BITESTORM_PROGRESS_V1,
      stats: BITESTORM_STATS_V1,
    });
  });

  it("accepts a full valid sample of each slot and has no denied keys", () => {
    expect(validatePayload("bitestorm", 1, "progress", progress)).toEqual({ ok: true });
    expect(validatePayload("bitestorm", 1, "stats", stats)).toEqual({ ok: true });
    expect(validatePayload("bitestorm", 1, "stats", { ...stats, first: "", last: "" })).toEqual({ ok: true });
    expect(findDeniedKey(progress)).toBeNull();
    expect(findDeniedKey(stats)).toBeNull();
  });

  it("rejects star value 8, stage key 9-1, negative counts, missing runs, date 2026-1-1, and unknown slots", () => {
    // Star value 8 (out of 1..7)
    expect(validatePayload("bitestorm", 1, "progress", { ...progress, stars: { "1-1": 8 } }).ok).toBe(false);
    expect(validatePayload("bitestorm", 1, "progress", { ...progress, stars: { "1-1": 0 } }).ok).toBe(false);

    // Stage key 9-1 (out of 1..8)
    expect(validatePayload("bitestorm", 1, "progress", { ...progress, stars: { "9-1": 3 } }).ok).toBe(false);
    expect(validatePayload("bitestorm", 1, "progress", { ...progress, best: { "9-1": { b: 10, c: 10 } } }).ok).toBe(false);
    expect(validatePayload("bitestorm", 1, "stats", { ...stats, stages: { "9-1": { n: 1, c: 1, d: 0 } } }).ok).toBe(false);
    expect(validatePayload("bitestorm", 1, "stats", { ...stats, boss: { "9-1": { hits: 1 } } }).ok).toBe(false);

    // Negative counts
    expect(validatePayload("bitestorm", 1, "stats", { ...stats, played: -1 }).ok).toBe(false);
    expect(validatePayload("bitestorm", 1, "stats", { ...stats, runs: { ...stats.runs, failed: -1 } }).ok).toBe(false);
    expect(validatePayload("bitestorm", 1, "stats", { ...stats, eaten: { minnow: -1 } }).ok).toBe(false);
    expect(validatePayload("bitestorm", 1, "progress", { ...progress, best: { "1-1": { b: -1, c: 0 } } }).ok).toBe(false);

    // Missing runs
    const { runs: _omitted, ...statsWithoutRuns } = stats;
    expect(validatePayload("bitestorm", 1, "stats", statsWithoutRuns).ok).toBe(false);

    // Non-ISO-padded date 2026-1-1
    expect(validatePayload("bitestorm", 1, "stats", { ...stats, first: "2026-1-1" }).ok).toBe(false);
    expect(validatePayload("bitestorm", 1, "stats", { ...stats, last: "2026-1-1" }).ok).toBe(false);

    // Unknown slot
    expect(validatePayload("bitestorm", 1, "settings", progress)).toEqual({ ok: false, detail: "unknown_schema" });
    expect(validatePayload("bitestorm", 2, "progress", progress)).toEqual({ ok: false, detail: "unknown_schema" });
  });

  it("enforces bounds on best.c, stage.f, entity keys, and style.big", () => {
    expect(validatePayload("bitestorm", 1, "progress", { ...progress, best: { "1-1": { b: 10, c: 100_001 } } }).ok).toBe(false);
    expect(validatePayload("bitestorm", 1, "stats", { ...stats, stages: { "1-1": { n: 1, c: 1, d: 0, f: 2 } } }).ok).toBe(false);
    expect(validatePayload("bitestorm", 1, "stats", { ...stats, eaten: { "1bad": 1 } }).ok).toBe(false);
    expect(validatePayload("bitestorm", 1, "stats", { ...stats, style: { ...stats.style, big: "x".repeat(33) } }).ok).toBe(false);
  });

  it("requires career in 0..1000000000000 on progress", () => {
    expect(validatePayload("bitestorm", 1, "progress", { ...progress, career: 0 })).toEqual({ ok: true });
    expect(validatePayload("bitestorm", 1, "progress", { ...progress, career: 1_000_000_000_000 })).toEqual({ ok: true });

    const { career: _omittedCareer, ...progressWithoutCareer } = progress;
    expect(validatePayload("bitestorm", 1, "progress", progressWithoutCareer).ok).toBe(false);
    expect(validatePayload("bitestorm", 1, "progress", { ...progress, career: -1 }).ok).toBe(false);
    expect(validatePayload("bitestorm", 1, "progress", { ...progress, career: 1_000_000_000_001 }).ok).toBe(false);
  });
});
