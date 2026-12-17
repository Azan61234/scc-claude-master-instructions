import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

test("core specialist registry passes validation", () => {
  const output = execFileSync(process.execPath, ["scripts/validate-agent-registry.mjs"], { encoding: "utf8" });
  assert.match(output, /Validated \d+ SCC logical agent definitions\./);
});
