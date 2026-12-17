import fs from "node:fs";
import path from "node:path";

export function validateAgentRegistry(data, schema) {
  const allowedTiers = new Set(["haiku", "sonnet", "opus", "fable", "deterministic"]);
  const allowedRisk = new Set(["low", "medium", "high", "critical"]);
  const allowedStatus = new Set(["draft", "active", "deprecated", "disabled"]);
  const required = ["id", "name", "domain", "purpose", "inputs", "outputs", "tools", "model", "risk", "approval", "evaluation", "version", "status"];
  const errors = [];
  const ids = new Set();

  if (!schema || schema.$schema !== "https://json-schema.org/draft/2020-12/schema") errors.push("agent schema must declare JSON Schema 2020-12");
  for (const key of required) {
    if (!schema?.required?.includes(key) || !schema?.properties?.[key]) errors.push(`schema is missing required property: ${key}`);
  }
  if (!Array.isArray(data?.agents) || data.agents.length === 0) errors.push("agents must be a non-empty array");

  for (const [index, agent] of (data?.agents ?? []).entries()) {
    const label = `agents[${index}]`;
    for (const key of ["id", "name", "domain", "purpose", "evaluation", "version"]) {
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
    if (!agent.inputs?.length || !agent.outputs?.length) errors.push(`${label} requires non-empty inputs and outputs`);
    if (!agent.model || !allowedTiers.has(agent.model.preferred_tier)) errors.push(`${label}.model.preferred_tier is invalid`);
    if (typeof agent.model?.escalation !== "string" || agent.model.escalation.length < 10) errors.push(`${label}.model.escalation must explain escalation`);
    if (!allowedRisk.has(agent.risk)) errors.push(`${label}.risk is invalid`);
    if (!allowedStatus.has(agent.status)) errors.push(`${label}.status is invalid`);
    if (!/^\d+\.\d+\.\d+$/.test(agent.version ?? "")) errors.push(`${label}.version must use semantic versioning`);
    if (agent.tools?.some(tool => typeof tool !== "string" || /\*/.test(tool))) errors.push(`${label}.tools must be named strings without wildcard permissions`);
    if (agent.status === "active" && (!agent.evaluation || !agent.approval?.length)) errors.push(`${label} active agents require evaluation and approval policy`);
  }
  return errors;
}

const registryPath = path.resolve(process.argv[2] ?? "registry/core-agents.json");
const schemaPath = path.resolve("schemas/agent-definition.schema.json");
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  try {
    const data = JSON.parse(fs.readFileSync(registryPath, "utf8"));
    const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    const errors = validateAgentRegistry(data, schema);
    if (errors.length) {
      console.error(errors.map(error => `- ${error}`).join("\n"));
      process.exitCode = 1;
    } else {
      console.log(`Passed built-in registry contract checks for ${data.agents.length} SCC logical agent definitions.`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
