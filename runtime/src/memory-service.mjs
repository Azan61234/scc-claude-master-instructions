import { randomUUID } from "node:crypto";

const CLASSIFICATIONS = new Set(["project", "internal", "public"]);
const DEFAULT_MAX_ITEMS = 100;
const DEFAULT_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

function requireText(value, name) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${name} is required`);
  return value.trim();
}

function scopeMatches(item, scope) {
  return item.tenantId === scope.tenantId && item.projectId === scope.projectId;
}

/**
 * Storage adapter contract:
 * append(record): Promise<void>
 * list({ tenantId, projectId, key?, limit }): Promise<record[]>
 *
 * Records are append-only. A production adapter must enforce tenant/project
 * predicates in the database query itself, not after fetching cross-tenant data.
 */
export function createMemoryService({ store, clock = () => Date.now(),
  maxItems = DEFAULT_MAX_ITEMS, maxAgeMs = DEFAULT_MAX_AGE_MS } = {}) {
  if (typeof store?.append !== "function" || typeof store?.list !== "function") {
    throw new TypeError("store must implement append(record) and list(query)");
  }
  if (!Number.isInteger(maxItems) || maxItems < 1 || !Number.isInteger(maxAgeMs) || maxAgeMs < 1) {
    throw new TypeError("memory limits must be positive integers");
  }

  async function remember(input) {
    const tenantId = requireText(input?.tenantId, "tenantId");
    const projectId = requireText(input?.projectId, "projectId");
    const key = requireText(input?.key, "key");
    const value = requireText(input?.value, "value");
    const classification = input.classification ?? "project";
    if (!CLASSIFICATIONS.has(classification)) {
      throw new TypeError("classification must be project, internal or public; restricted data is not accepted");
    }
    const source = input.source;
    if (!source || typeof source.type !== "string" || !source.type.trim() ||
        typeof source.ref !== "string" || !source.ref.trim()) {
      throw new TypeError("source.type and source.ref are required for provenance");
    }
    const confidence = input.confidence ?? 1;
    if (typeof confidence !== "number" || confidence < 0 || confidence > 1) {
      throw new TypeError("confidence must be between 0 and 1");
    }
    const now = clock();
    const requestedExpiry = input.expiresAt ?? now + maxAgeMs;
    if (!Number.isFinite(requestedExpiry) || requestedExpiry <= now || requestedExpiry > now + maxAgeMs) {
      throw new TypeError("expiresAt must be in the future and within maxAgeMs");
    }
    const existing = await store.list({ tenantId, projectId, key, limit: maxItems });
    const active = existing.filter(item => item.status === "active" && item.expiresAt > now);
    const latest = active.sort((a, b) => b.createdAt - a.createdAt)[0];
    const record = Object.freeze({
      id: randomUUID(), tenantId, projectId, key, value, classification,
      source: { type: source.type.trim(), ref: source.ref.trim(), observedAt: source.observedAt ?? now },
      confidence, status: "active", supersedes: latest?.id ?? null,
      createdAt: now, expiresAt: requestedExpiry
    });
    await store.append(record);
    return { ...record, conflict: Boolean(latest && latest.value !== value) };
  }

  async function retrieve({ tenantId, projectId, key, limit = maxItems, includeExpired = false } = {}) {
    tenantId = requireText(tenantId, "tenantId");
    projectId = requireText(projectId, "projectId");
    if (!Number.isInteger(limit) || limit < 1 || limit > maxItems) throw new TypeError("limit exceeds configured memory bound");
    const now = clock();
    const records = await store.list({ tenantId, projectId, ...(key ? { key: requireText(key, "key") } : {}), limit });
    const scoped = records.filter(item => scopeMatches(item, { tenantId, projectId }));
    const visible = scoped.filter(item => includeExpired || item.expiresAt > now);
    const latestByKey = new Map();
    for (const item of visible.sort((a, b) => a.createdAt - b.createdAt)) {
      if (item.status === "active") latestByKey.set(item.key, item);
    }
    return [...latestByKey.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit)
      .map(item => ({ ...item, freshness: item.expiresAt > now ? "fresh" : "expired" }));
  }

  return Object.freeze({ remember, retrieve });
}

/** Test-only adapter. Do not use as durable or multi-process production storage. */
export function createInMemoryMemoryStore() {
  const records = [];
  return {
    async append(record) { records.push(structuredClone(record)); },
    async list({ tenantId, projectId, key, limit }) {
      return records.filter(item => item.tenantId === tenantId && item.projectId === projectId &&
        (key === undefined || item.key === key)).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit)
        .map(item => structuredClone(item));
    }
  };
}
