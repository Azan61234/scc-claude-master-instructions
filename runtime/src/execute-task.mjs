import { randomUUID } from "node:crypto";

function retryable(error) {
  if (error?.name === "AbortError" || error?.name === "APIUserAbortError") return false;
  const status = error?.status;
  return [408, 409, 429].includes(status) || (Number.isInteger(status) && status >= 500) ||
    ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN"].includes(error?.code);
}

function delay(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("Aborted"));
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error("Aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function executeTask({
  taskId = randomUUID(), provider, budgetLedger, request, estimatedInputTokens,
  maxOutputTokens = request?.max_tokens, timeoutMs = 60_000, maxRetries = 1,
  retryBaseDelayMs = 100, signal, telemetry = () => {}
}) {
  if (!provider?.createMessage || !budgetLedger?.reserve || !budgetLedger?.settle) throw new TypeError("provider and budgetLedger are required");
  if (!request?.model || !Array.isArray(request.messages)) throw new TypeError("A model and messages are required");
  for (const [name, value] of Object.entries({ estimatedInputTokens, maxOutputTokens, timeoutMs, maxRetries, retryBaseDelayMs })) {
    if (!Number.isInteger(value) || value < 0 || (name === "timeoutMs" && value === 0)) throw new TypeError(`${name} must be a valid non-negative integer`);
  }
  if (maxRetries > 2) throw new RangeError("maxRetries cannot exceed 2");
  const startedAt = Date.now();
  telemetry({ type: "task.started", taskId, model: request.model, at: startedAt });

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (signal?.aborted) return { status: "cancelled", taskId, attempts: attempt, reason: "caller_cancelled" };
    const reservation = budgetLedger.reserve({ estimatedInputTokens, maxOutputTokens });
    if (!reservation.allowed) {
      telemetry({ type: "task.budget_blocked", taskId, reason: reservation.reason });
      return { status: "budget_blocked", taskId, reason: reservation.reason, attempts: attempt };
    }
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    try {
      const response = await provider.createMessage(request, { signal: requestSignal, timeoutMs });
      const usage = response.usage ?? { inputTokens: 0, outputTokens: 0 };
      const settlement = budgetLedger.settle(reservation.reservationId, usage);
      const toolCalls = (response.content ?? []).filter(block => block.type === "tool_use").map(block => ({
        id: block.id, name: block.name, input: block.input
      }));
      const result = {
        status: settlement.exceeded ? "budget_exceeded" : (toolCalls.length ? "tool_calls_pending" : "succeeded"),
        taskId, attempts: attempt + 1, response, toolCalls, usage: settlement.usage,
        durationMs: Date.now() - startedAt
      };
      telemetry({ type: "task.completed", taskId, model: request.model, attempts: attempt + 1, usage, requestId: response.requestId ?? null, status: result.status, durationMs: result.durationMs });
      return result;
    } catch (error) {
      budgetLedger.settle(reservation.reservationId, { inputTokens: 0, outputTokens: 0 });
      const callerCancelled = Boolean(signal?.aborted);
      const timedOut = Boolean(timeoutSignal.aborted && !callerCancelled);
      const stopped = callerCancelled || timedOut;
      if (!stopped && retryable(error) && attempt < maxRetries) {
        telemetry({ type: "task.retry", taskId, attempt: attempt + 1, status: error.status ?? null, code: error.code ?? null });
        try { await delay(retryBaseDelayMs * (2 ** attempt), signal); } catch { return { status: "cancelled", taskId, attempts: attempt + 1, reason: "caller_cancelled" }; }
        continue;
      }
      const status = callerCancelled ? "cancelled" : timedOut ? "timed_out" : "failed";
      const result = { status, taskId, attempts: attempt + 1,
        error: { name: error?.name ?? "Error", message: error?.message ?? "Provider request failed", status: error?.status ?? null },
        durationMs: Date.now() - startedAt };
      telemetry({ type: status === "timed_out" ? "task.timed_out" : "task.failed", taskId, attempts: attempt + 1, status: result.status, errorName: result.error.name, httpStatus: result.error.status });
      return result;
    }
  }
  return { status: "failed", taskId, error: { message: "Retry loop exhausted" } };
}
