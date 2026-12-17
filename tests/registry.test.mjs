import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateAgentRegistry } from "../scripts/validate-agent-registry.mjs";

const registry = JSON.parse(fs.readFileSync("registry/core-agents.json", "utf8"));
const schema = JSON.parse(fs.readFileSync("schemas/agent-definition.schema.json", "utf8"));

test("core specialist registry passes validation", () => {
  assert.deepEqual(validateAgentRegistry(registry, schema), []);
});

test("duplicate specialist IDs are rejected", () => {
  const copy = structuredClone(registry);
  copy.agents.push(structuredClone(copy.agents[0]));
  assert.ok(validateAgentRegistry(copy, schema).some(error => error.includes("duplicate agent id")));
});

test("wildcard tool permissions are rejected", () => {
  const copy = structuredClone(registry);
  copy.agents[0].tools.push("*");
  assert.ok(validateAgentRegistry(copy, schema).some(error => error.includes("wildcard permissions")));
});

test("active specialists must have evaluation and approval policy", () => {
  const copy = structuredClone(registry);
  copy.agents[0].approval = [];
  assert.ok(validateAgentRegistry(copy, schema).some(error => error.includes("active agents require evaluation")));
});
