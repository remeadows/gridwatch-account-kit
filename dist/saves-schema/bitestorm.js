const STAGE_KEY = /^[1-8]-(10|[1-9])$/;
const ENTITY_KEY = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
const COUNT = { type: "integer", min: 0, max: 1_000_000_000 };
const DATE_STRING = { type: "string", maxLength: 10, pattern: /^(\d{4}-\d{2}-\d{2})?$/ };
/** Frozen v1 wire shape for bitestorm / progress: stage star bitmasks/counts, per-stage bests, and running career total. */
export const BITESTORM_PROGRESS_V1 = {
    type: "object",
    properties: {
        stars: {
            type: "record",
            keyPattern: STAGE_KEY,
            value: { type: "integer", min: 1, max: 7 },
        },
        best: {
            type: "record",
            keyPattern: STAGE_KEY,
            value: {
                type: "object",
                properties: {
                    b: COUNT,
                    c: { type: "integer", min: 0, max: 100_000 },
                },
            },
        },
        career: { type: "integer", min: 0, max: 1_000_000_000_000 },
    },
};
/** Frozen v1 wire shape for bitestorm / stats: lifetime counters, per-stage totals, and style records. */
export const BITESTORM_STATS_V1 = {
    type: "object",
    properties: {
        build: COUNT,
        first: DATE_STRING,
        last: DATE_STRING,
        played: COUNT,
        runs: {
            type: "object",
            properties: {
                started: COUNT,
                cleared: COUNT,
                failed: COUNT,
            },
        },
        eaten: {
            type: "record",
            keyPattern: ENTITY_KEY,
            value: COUNT,
        },
        lost: {
            type: "record",
            keyPattern: ENTITY_KEY,
            value: COUNT,
        },
        stages: {
            type: "record",
            keyPattern: STAGE_KEY,
            value: {
                type: "object",
                optional: ["t", "f"],
                properties: {
                    n: COUNT,
                    c: COUNT,
                    d: COUNT,
                    t: COUNT,
                    f: { type: "integer", min: 0, max: 1 },
                },
            },
        },
        boss: {
            type: "record",
            keyPattern: STAGE_KEY,
            value: {
                type: "object",
                properties: {
                    hits: COUNT,
                },
            },
        },
        style: {
            type: "object",
            properties: {
                dash: COUNT,
                stun: COUNT,
                pop: COUNT,
                pearl: COUNT,
                starfish: COUNT,
                shield: COUNT,
                tier: COUNT,
                chain: COUNT,
                big: { type: "string", maxLength: 32 },
            },
        },
    },
};
