import fs from "node:fs";
import path from "node:path";

const file = path.resolve("registry/core-agents.json");
const data = JSON.parse(fs.readFileSync(file, "utf8"));
const allowedTiers = new Set(["haiku", "sonnet", "opus", "fable", "deterministic"]);
const allowedRisk = new Set(["low", "medium", "high", "critical"]);
const allowedStatus = new Set(["draft", "active", "deprecated", "disabled"]);
const requiredStrings = ["id", "name", "domain", "purpose", "evaluation", "version"];
const ids = new Set();
const errors = [];

if (!Array.isArray(data.agents) || data.agents.length === 0) errors.push("agents must be a non-empty array");

for (const [index, agent] of (data.agents ?? []).entries()) {
  const label = `agents[${index}]`;
  for (const key of requiredStrings) {
    if (typeof agent[key] !== "string" || !agent[key].trim()) errors.push(`${label}.${key} is required`);
  }
  if (typeof agent.id === "string") {
    if (!/^[a-z0-9]+([.-][a-z0-9]+)+$/.test(agent.id)) errors.push(`${label}.id has invalid format: ${agent.id}`);
    if (ids.has(agent.id)) errors.push(`duplicate agent id: ${agent.id}`);
    ids.add(agent.id);
  }
  for (const key of ["inputs", "outputs", "tools", "approval"]) {
    if (!Array.isArray(agent[key])) errors.push(`${label}.${key} must be an array`);
  }
  if (!agent.model || !allowedTiers.has(agent.model.preferred_tier)) errors.push(`${label}.model.preferred_tier is invalid`);
  if (typeof agent.model?.escalation !== "string" || agent.model.escalation.length < 10) errors.push(`${label}.model.escalation must explain escalation`);
  if (!allowedRisk.has(agent.risk)) errors.push(`${label}.risk is invalid`);
  if (!allowedStatus.has(agent.status)) errors.push(`${label}.status is invalid`);
  if (agent.tools?.some(tool => /\*/.test(tool))) errors.push(`${label}.tools must not contain wildcard permissions`);
}
if (errors.length) {
  console.error(errors.map(e => `- ${e}`).join("\n"));
  process.exit(1);
}
console.log(`Validated ${data.agents.length} SCC logical agent definitions.`);
