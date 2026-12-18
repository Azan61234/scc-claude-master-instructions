function abortError() {
  const error = new Error("Worker supervisor stopped");
  error.name = "AbortError";
  return error;
}

function wait(ms, signal) {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function cleanup() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
    function done() {
      cleanup();
      resolve();
    }
    function onAbort() {
      cleanup();
      reject(abortError());
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Runs a bounded worker loop around injected queue adapters.
 * poll/recoverPending return normalized message envelopes; the supervisor
 * deliberately does not assume a Redis client's response shape.
 */
export function createWorkerSupervisor({
  poll,
  handle,
  recoverPending,
  concurrency = 4,
  idleDelayMs = 500,
  onError = () => {}
} = {}) {
  if (typeof poll !== "function" || typeof handle !== "function") {
    throw new TypeError("poll and handle functions are required");
  }
  if (recoverPending !== undefined && typeof recoverPending !== "function") {
    throw new TypeError("recoverPending must be a function");
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) {
    throw new RangeError("concurrency must be 1-32");
  }
  if (!Number.isInteger(idleDelayMs) || idleDelayMs < 10 || idleDelayMs > 30_000) {
    throw new RangeError("idleDelayMs must be 10-30000");
  }
  if (typeof onError !== "function") throw new TypeError("onError must be a function");

  let running = false;
  const active = new Set();

  async function dispatch(messages, signal) {
    let cursor = 0;
    const count = Math.min(concurrency, messages.length);
    const runners = Array.from({ length: count }, async () => {
      while (!signal?.aborted) {
        const index = cursor++;
        if (index >= messages.length) return;
        const message = messages[index];
        const task = Promise.resolve().then(() => handle(message, { signal }));
        active.add(task);
        try {
          await task;
        } catch (error) {
          try { await onError(error, message); } catch { /* error reporting cannot kill the worker loop */ }
        } finally {
          active.delete(task);
        }
      }
    });
    await Promise.all(runners);
  }

  return Object.freeze({
    get activeCount() { return active.size; },
    async run({ signal } = {}) {
      if (running) throw new Error("Worker supervisor is already running");
      running = true;
      try {
        while (!signal?.aborted) {
          let recovered = [];
          let fresh = [];
          try {
            if (recoverPending) recovered = await recoverPending({ signal }) ?? [];
            if (!signal?.aborted) fresh = await poll({ signal }) ?? [];
          } catch (error) {
            try { await onError(error, null); } catch { /* keep shutdown path reliable */ }
            if (!signal?.aborted) {
              try { await wait(idleDelayMs, signal); } catch { break; }
            }
            continue;
          }
          if (!Array.isArray(recovered) || !Array.isArray(fresh)) {
            try { await onError(new TypeError("poll and recoverPending must return arrays"), null); } catch {}
            try { await wait(idleDelayMs, signal); } catch { break; }
            continue;
          }
          const batch = [...recovered, ...fresh];
          if (batch.length) await dispatch(batch, signal);
          else {
            try { await wait(idleDelayMs, signal); } catch { break; }
          }
        }
      } finally {
        // Graceful shutdown: stop claiming new work, then drain in-flight handlers.
        await Promise.allSettled([...active]);
        running = false;
      }
      return { stopped: true, activeCount: active.size };
    }
  });
}
