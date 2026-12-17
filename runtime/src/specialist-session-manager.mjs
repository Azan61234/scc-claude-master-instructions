import { randomUUID } from "node:crypto";

export function createSpecialistSessionManager({
  runSpecialist, maxSessions = 4, defaultTimeoutMs = 60_000, clock = () => Date.now()
} = {}) {
  if (typeof runSpecialist !== "function") throw new TypeError("runSpecialist callback is required");
  if (!Number.isInteger(maxSessions) || maxSessions < 1) throw new TypeError("maxSessions must be positive");
  if (!Number.isInteger(defaultTimeoutMs) || defaultTimeoutMs < 1) throw new TypeError("defaultTimeoutMs must be positive");

  const active = new Map();

  async function run({ sessionId = randomUUID(), specialistId, input, timeoutMs = defaultTimeoutMs, signal } = {}) {
    if (typeof specialistId !== "string" || !specialistId.trim()) throw new TypeError("specialistId is required");
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > defaultTimeoutMs) {
      throw new RangeError("timeoutMs must be within the configured session timeout");
    }
    if (active.has(sessionId)) throw new Error("sessionId is already active");
    if (active.size >= maxSessions) return { status: "capacity_exceeded", sessionId, specialistId };

    const controller = new AbortController();
    const startedAt = clock();
    const onAbort = () => controller.abort(signal.reason ?? new Error("Caller cancelled"));
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error("Session timed out")), timeoutMs);
    const session = { sessionId, specialistId, startedAt, controller };
    active.set(sessionId, session);

    let onSessionAbort;
    try {
      if (controller.signal.aborted) {
        return { status: signal?.aborted ? "cancelled" : "timed_out", sessionId, specialistId };
      }
      const aborted = new Promise((_, reject) => {
        onSessionAbort = () => reject(controller.signal.reason ?? new Error("Session aborted"));
        controller.signal.addEventListener("abort", onSessionAbort, { once: true });
      });
      const execution = Promise.resolve().then(() =>
        runSpecialist({ specialistId, input, signal: controller.signal, sessionId })
      );
      const output = await Promise.race([execution, aborted]);
      return { status: "succeeded", sessionId, specialistId, output, durationMs: Math.max(0, clock() - startedAt) };
    } catch (error) {
      const status = signal?.aborted ? "cancelled" :
        (controller.signal.aborted ? "timed_out" : "failed");
      return { status, sessionId, specialistId,
        error: { name: error?.name ?? "Error", message: error?.message ?? "Specialist execution failed" },
        durationMs: Math.max(0, clock() - startedAt) };
    } finally {
      clearTimeout(timer);
      if (onSessionAbort) controller.signal.removeEventListener("abort", onSessionAbort);
      signal?.removeEventListener("abort", onAbort);
      active.delete(sessionId);
    }
  }

  return Object.freeze({
    run,
    cancel(sessionId, reason = new Error("Session cancelled")) {
      const session = active.get(sessionId);
      if (!session) return false;
      session.controller.abort(reason);
      return true;
    },
    activeSessions() {
      return [...active.values()].map(({ sessionId, specialistId, startedAt }) => ({
        sessionId, specialistId, startedAt
      }));
    },
    get size() { return active.size; }
  });
}
