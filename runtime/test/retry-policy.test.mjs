import test from "node:test";
import assert from "node:assert/strict";
import { calculateRetryDelay, classifyTaskFailure } from "../src/retry-policy.mjs";

test("classifies transient and permanent failures without persisting raw messages", () => {
  assert.equal(classifyTaskFailure({ code: "ETIMEDOUT" }), "TRANSIENT");
  assert.equal(classifyTaskFailure({ code: "RATE_LIMITED" }), "RATE_LIMIT");
  assert.equal(classifyTaskFailure({ code: "UPSTREAM_5XX" }), "UPSTREAM_UNAVAILABLE");
  assert.equal(classifyTaskFailure({ code: "INVALID_INPUT", message: "private" }), "PERMANENT");
  assert.equal(classifyTaskFailure({ retryable: true }), "TRANSIENT");
});

test("calculates bounded exponential backoff with deterministic jitter", () => {
  assert.equal(calculateRetryDelay({ attempt: 1, baseDelayMs: 1000, random: () => 0.5 }), 1000);
  assert.equal(calculateRetryDelay({ attempt: 2, baseDelayMs: 1000, random: () => 0 }), 1600);
  assert.equal(calculateRetryDelay({ attempt: 3, baseDelayMs: 1000, maxDelayMs: 2500, jitterRatio: 0, random: () => 0.9 }), 2500);
});

test("rejects unsafe retry configuration and invalid random samples", () => {
  assert.throws(() => calculateRetryDelay({ attempt: 0 }), /attempt/);
  assert.throws(() => calculateRetryDelay({ attempt: 1, baseDelayMs: 99 }), /baseDelayMs/);
  assert.throws(() => calculateRetryDelay({ attempt: 1, baseDelayMs: 1000, maxDelayMs: 999 }), /maxDelayMs/);
  assert.throws(() => calculateRetryDelay({ attempt: 1, random: () => 1 }), /random/);
});
