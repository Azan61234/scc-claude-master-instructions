const CHECK_NAME = /^[a-z][a-z0-9_-]{0,39}$/;

/**
 * Readiness probe for injected dependency checks. Output is deliberately
 * payload-free: no URLs, credentials, exception messages or environment values.
 */
export function createRuntimeHealth({ checks, timeoutMs = 1500, clock = () => Date.now() } = {}) {
  if (!checks || typeof checks !== "object" || Array.isArray(checks)) throw new TypeError("checks must be an object");
  const entries = Object.entries(checks);
  if (!entries.length || entries.some(([name, fn]) => !CHECK_NAME.test(name) || typeof fn !== "function")) {
    throw new TypeError("checks must contain named async functions");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 10_000) throw new RangeError("timeoutMs must be 50-10000");

  async function runCheck(name, check) {
    const started = clock();
    let timer;
    try {
      const outcome = await Promise.race([
        Promise.resolve().then(() => check()),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "HEALTH_TIMEOUT" })), timeoutMs);
          timer.unref?.();
        })
      ]);
      return { name, status: outcome === false ? "failed" : "ok", durationMs: Math.max(0, clock() - started) };
    } catch (error) {
      return {
        name,
        status: error?.code === "HEALTH_TIMEOUT" ? "timeout" : "failed",
        durationMs: Math.max(0, clock() - started)
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return Object.freeze({
    async readiness() {
      const results = await Promise.all(entries.map(([name, check]) => runCheck(name, check)));
      const ready = results.every(item => item.status === "ok");
      return Object.freeze({
        status: ready ? "ready" : "not_ready",
        checkedAt: clock(),
        checks: Object.freeze(results.map(Object.freeze))
      });
    },
    liveness() {
      return Object.freeze({ status: "alive", checkedAt: clock() });
    }
  });
}
