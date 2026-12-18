function abortError() {
  const error = new Error("Outbox relay stopped");
  error.name = "AbortError";
  return error;
}

function wait(ms, signal) {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    const onAbort = () => { cleanup(); reject(abortError()); };
    function cleanup() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Bounded polling loop for an outbox relay.
 * Scope discovery is injected from trusted application context; tenant IDs
 * are never inferred from queue messages or model output.
 */
export function createOutboxRelaySupervisor({
  dispatch,
  getScopes,
  intervalMs = 1000,
  batchSize = 20,
  leaseMs = 30_000,
  maxBatchesPerScope = 1,
  maxScopesPerCycle = 100,
  onError = () => {}
} = {}) {
  if (typeof dispatch !== "function" || typeof getScopes !== "function") {
    throw new TypeError("dispatch and getScopes functions are required");
  }
  if (!Number.isInteger(intervalMs) || intervalMs < 50 || intervalMs > 60_000) {
    throw new RangeError("intervalMs must be 50-60000");
  }
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
    throw new RangeError("batchSize must be 1-100");
  }
  if (!Number.isInteger(leaseMs) || leaseMs < 1000 || leaseMs > 300_000) {
    throw new RangeError("leaseMs must be 1000-300000");
  }
  if (!Number.isInteger(maxBatchesPerScope) || maxBatchesPerScope < 1 || maxBatchesPerScope > 10) {
    throw new RangeError("maxBatchesPerScope must be 1-10");
  }
  if (!Number.isInteger(maxScopesPerCycle) || maxScopesPerCycle < 1 || maxScopesPerCycle > 1000) {
    throw new RangeError("maxScopesPerCycle must be 1-1000");
  }
  if (typeof onError !== "function") throw new TypeError("onError must be a function");

  let running = false;
  return Object.freeze({
    async run({ signal } = {}) {
      if (running) throw new Error("Outbox relay supervisor is already running");
      running = true;
      let cycles = 0;
      let published = 0;
      let failed = 0;
      try {
        while (!signal?.aborted) {
          let scopes;
          try {
            scopes = await getScopes({ signal });
            if (!Array.isArray(scopes)) throw new TypeError("getScopes must return an array");
          } catch (error) {
            try { await onError(error, "scope-discovery"); } catch {}
            if (!signal?.aborted) {
              try { await wait(intervalMs, signal); } catch { break; }
            }
            continue;
          }

          if (scopes.length > maxScopesPerCycle) {
            try {
              await onError(new RangeError(`Scope list capped at ${maxScopesPerCycle} per cycle`), "scope-cap");
            } catch {}
          }
          for (const scope of scopes.slice(0, maxScopesPerCycle)) {
            if (signal?.aborted) break;
            if (typeof scope?.tenantId !== "string" || !scope.tenantId.trim() ||
                typeof scope?.projectId !== "string" || !scope.projectId.trim()) {
              try { await onError(new TypeError("Each relay scope requires tenantId and projectId"), "scope-validation"); } catch {}
              continue;
            }
            for (let batch = 0; batch < maxBatchesPerScope && !signal?.aborted; batch += 1) {
              try {
                const result = await dispatch({
                  tenantId: scope.tenantId,
                  projectId: scope.projectId,
                  limit: batchSize,
                  leaseMs
                });
                if (!result || !Number.isInteger(result.claimed) ||
                    !Number.isInteger(result.published) || !Number.isInteger(result.failed)) {
                  throw new TypeError("dispatch must return claimed, published and failed integer counts");
                }
                published += result.published;
                failed += result.failed;
                if (result.claimed < batchSize) break;
              } catch (error) {
                try { await onError(error, "dispatch"); } catch {}
                break;
              }
            }
          }
          cycles += 1;
          if (!signal?.aborted) {
            try { await wait(intervalMs, signal); } catch { break; }
          }
        }
      } finally {
        running = false;
      }
      return { stopped: true, cycles, published, failed };
    }
  });
}
