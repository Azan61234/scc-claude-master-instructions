import { classifyTaskFailure, calculateRetryDelay } from "./retry-policy.mjs";
const REQUIRED = ["tenantId", "projectId", "planId", "taskId", "idempotencyKey"];

function incrementMetric(metrics, name) {
  try { metrics?.increment?.(name); } catch { /* observability must never change task correctness */ }
}

function validateMessage(message) {
  for (const key of REQUIRED) {
    if (typeof message?.[key] !== "string" || !message[key].trim()) {
      throw new TypeError(`Task message requires ${key}`);
    }
  }
}

function createAbortError(message = "Task execution cancelled") {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

function startLeaseHeartbeat({ taskStore, scope, workerId, fencingToken, leaseMs, intervalMs, controller }) {
  let stopped = false;
  let leaseLost = false;
  let timer;
  let wakeTimer;

  const promise = (async () => {
    while (!stopped) {
      await new Promise(resolve => {
        wakeTimer = resolve;
        timer = setTimeout(resolve, intervalMs);
        timer.unref?.();
      });
      wakeTimer = undefined;
      if (stopped) return;
      try {
        const renewed = await taskStore.renew({ ...scope, workerId, fencingToken, leaseMs });
        if (!renewed) {
          leaseLost = true;
          controller.abort(createAbortError("Worker lease lost"));
          return;
        }
      } catch (error) {
        leaseLost = true;
        controller.abort(error);
        return;
      }
    }
  })().catch(error => {
    leaseLost = true;
    controller.abort(error);
  });

  return {
    get leaseLost() { return leaseLost; },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      wakeTimer?.();
      await promise;
    }
  };
}

/**
 * One-message worker coordinator. executeTask must resolve task input from a
 * trusted application store; queue messages contain references only.
 * PostgreSQL claim/fencing is the correctness boundary, not Redis delivery.
 */
export function createTaskWorker({
  queue, taskStore, workerId, executeTask, leaseMs = 60_000,
  heartbeatIntervalMs = Math.floor(leaseMs / 3),
  retryBaseDelayMs = 1000, retryMaxDelayMs = 300_000, retryJitterRatio = 0.2, retryRandom = Math.random,
  metrics = null
} = {}) {
  if (typeof queue?.ack !== "function") throw new TypeError("queue.ack is required");
  if (typeof taskStore?.claim !== "function" || typeof taskStore?.finish !== "function" ||
      typeof taskStore?.get !== "function") {
    throw new TypeError("taskStore.claim, finish and get are required");
  }
  if (typeof workerId !== "string" || workerId.length < 16 || workerId.length > 256) {
    throw new TypeError("workerId must be 16-256 characters");
  }
  if (typeof executeTask !== "function") throw new TypeError("executeTask is required");
  if (!Number.isInteger(leaseMs) || leaseMs < 1000 || leaseMs > 300_000) throw new RangeError("leaseMs must be 1000-300000");
  if (typeof taskStore.renew !== "function") throw new TypeError("taskStore.renew is required");
  if (!Number.isInteger(heartbeatIntervalMs) || heartbeatIntervalMs < 100 ||
      heartbeatIntervalMs >= leaseMs / 2) {
    throw new RangeError("heartbeatIntervalMs must be at least 100ms and less than half the lease duration");
  }

  return Object.freeze({
    async handle({ messageId, message, signal } = {}) {
      if (typeof messageId !== "string" || !messageId.trim()) throw new TypeError("messageId is required");
      validateMessage(message);
      if (signal?.aborted) return { status: "cancelled", acknowledged: false };

      const scope = {
        tenantId: message.tenantId, projectId: message.projectId,
        planId: message.planId, taskId: message.taskId
      };
      const claim = await taskStore.claim({ ...scope, workerId, leaseMs });
      if (!claim) {
        const existing = await taskStore.get(scope);
        if (existing && ["succeeded", "failed", "cancelled", "dead_lettered"].includes(existing.status)) {
          await queue.ack(messageId);
          return { status: "duplicate_terminal", acknowledged: true };
        }
        return { status: "busy_or_not_claimable", acknowledged: false };
      }

      incrementMetric(metrics, "tasks_claimed");
      const fencingToken = String(claim.fencing_token);
      const controller = new AbortController();
      const forwardAbort = () => controller.abort(signal.reason ?? createAbortError());
      signal?.addEventListener("abort", forwardAbort, { once: true });
      if (signal?.aborted) forwardAbort();

      const heartbeat = startLeaseHeartbeat({
        taskStore, scope, workerId, fencingToken, leaseMs,
        intervalMs: heartbeatIntervalMs, controller
      });
      let terminalStatus = "succeeded";
      let errorCode = null;
      let failureCategory = null;
      let result;
      try {
        result = await executeTask(Object.freeze({
          ...scope,
          idempotencyKey: message.idempotencyKey,
          workerId,
          specialistId: claim.specialist_id,
          fencingToken,
          renewLease: () => taskStore.renew({ ...scope, workerId, fencingToken, leaseMs }),
          signal: controller.signal
        }));
        if (signal?.aborted || controller.signal.aborted) terminalStatus = "cancelled";
      } catch (error) {
        terminalStatus = signal?.aborted || controller.signal.aborted ? "cancelled" : "failed";
        errorCode = typeof error?.code === "string" ? error.code.slice(0, 100) : "TASK_EXECUTION_FAILED";
        failureCategory = classifyTaskFailure(error);
      } finally {
        await heartbeat.stop();
        signal?.removeEventListener("abort", forwardAbort);
      }

      if (heartbeat.leaseLost) {
        incrementMetric(metrics, "tasks_lease_lost");
        return { status: "lease_lost", acknowledged: false };
      }
      if (terminalStatus === "failed" && failureCategory !== "PERMANENT" && typeof taskStore.retry === "function") {
        const delayMs = calculateRetryDelay({
          attempt: Number(claim.attempt ?? 1),
          baseDelayMs: retryBaseDelayMs,
          maxDelayMs: retryMaxDelayMs,
          jitterRatio: retryJitterRatio,
          random: retryRandom
        });
        const retried = await taskStore.retry({
          ...scope, workerId, fencingToken,
          idempotencyKey: message.idempotencyKey,
          failureCategory, errorCode, delayMs
        });
        if (!retried) return { status: "lease_lost", acknowledged: false };
        await queue.ack(messageId);
        incrementMetric(metrics, retried.status === "dead_lettered" ? "tasks_dead_lettered" : "tasks_retried");
        return {
          status: retried.status, acknowledged: true,
          retryScheduled: retried.status === "queued",
          deadLettered: retried.status === "dead_lettered",
          nextAttemptAt: retried.nextAttemptAt
        };
      }
      if (terminalStatus === "failed" && failureCategory === "PERMANENT" && typeof taskStore.deadLetter === "function") {
        const dead = await taskStore.deadLetter({ ...scope, workerId, fencingToken, errorCode, failureCategory });
        if (!dead) return { status: "lease_lost", acknowledged: false };
        await queue.ack(messageId);
        incrementMetric(metrics, "tasks_dead_lettered");
        return { status: "dead_lettered", acknowledged: true, deadLettered: true };
      }
      const finished = await taskStore.finish({
        ...scope, workerId, fencingToken, status: terminalStatus, errorCode
      });
      if (!finished) return { status: "lease_lost", acknowledged: false };
      await queue.ack(messageId);
      if (terminalStatus === "succeeded") incrementMetric(metrics, "tasks_succeeded");
      if (terminalStatus === "failed") incrementMetric(metrics, "tasks_failed");
      return { status: terminalStatus, acknowledged: true, result: terminalStatus === "succeeded" ? result : undefined };
    }
  });
}
