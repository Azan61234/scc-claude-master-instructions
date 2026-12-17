import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function loadAgentRegistry({ registryPath = path.join(packageRoot, "registry/core-agents.json") } = {}) {
  const resolved = path.resolve(registryPath);
  const data = JSON.parse(fs.readFileSync(resolved, "utf8"));
  if (!Array.isArray(data.agents)) throw new Error("Registry must contain an agents array");
  return data;
}

export function discoverAgents({ registry, query, domains = [], limit = 3 }) {
  if (!registry?.agents || typeof query !== "string" || !query.trim()) return [];
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error("limit must be an integer from 1 to 20");
  const terms = query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const allowedDomains = new Set(domains);
  const ranked = registry.agents
    .filter(agent => agent.status === "active" && (!allowedDomains.size || allowedDomains.has(agent.domain)))
    .map(agent => {
      const haystack = [agent.id, agent.name, agent.domain, agent.purpose, ...(agent.accepts ?? [])].join(" ").toLowerCase();
      const score = terms.reduce((sum, term) => sum + (haystack.includes(term) ? 1 : 0), 0);
      return { agent, score };
    })
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.agent.id.localeCompare(b.agent.id))
    .slice(0, limit);
  return ranked.map(({ agent, score }) => ({ id: agent.id, name: agent.name, domain: agent.domain, risk: agent.risk, preferredTier: agent.model.preferred_tier, score }));
}
