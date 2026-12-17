export class BudgetLedger {
  constructor({ maxCalls, maxInputTokens, maxOutputTokens, maxTotalTokens }) {
    for (const [key, value] of Object.entries({ maxCalls, maxInputTokens, maxOutputTokens, maxTotalTokens })) {
      if (!Number.isInteger(value) || value < 0) throw new TypeError(`${key} must be a non-negative integer`);
    }
    this.limits = { maxCalls, maxInputTokens, maxOutputTokens, maxTotalTokens };
    this.calls = 0;
    this.inputTokens = 0;
    this.outputTokens = 0;
    this.reserved = new Map();
    this.nextId = 1;
  }

  reserve({ estimatedInputTokens, maxOutputTokens }) {
    if (!Number.isInteger(estimatedInputTokens) || estimatedInputTokens < 0 ||
        !Number.isInteger(maxOutputTokens) || maxOutputTokens < 0) throw new TypeError("Token reservations must be non-negative integers");
    const reservedInput = [...this.reserved.values()].reduce((sum, item) => sum + item.input, 0);
    const reservedOutput = [...this.reserved.values()].reduce((sum, item) => sum + item.output, 0);
    const usedTotal = this.inputTokens + this.outputTokens + reservedInput + reservedOutput;
    if (this.calls + this.reserved.size >= this.limits.maxCalls) return { allowed: false, reason: "call_limit" };
    if (estimatedInputTokens > this.limits.maxInputTokens - this.inputTokens - reservedInput) return { allowed: false, reason: "input_token_limit" };
    if (maxOutputTokens > this.limits.maxOutputTokens - this.outputTokens - reservedOutput) return { allowed: false, reason: "output_token_limit" };
    if (estimatedInputTokens + maxOutputTokens > this.limits.maxTotalTokens - usedTotal) return { allowed: false, reason: "total_token_limit" };
    const id = this.nextId++;
    this.reserved.set(id, { input: estimatedInputTokens, output: maxOutputTokens });
    return { allowed: true, reservationId: id };
  }

  settle(reservationId, { inputTokens, outputTokens }) {
    const reservation = this.reserved.get(reservationId);
    if (!reservation) throw new Error("Unknown or already settled reservation");
    if (!Number.isInteger(inputTokens) || inputTokens < 0 || !Number.isInteger(outputTokens) || outputTokens < 0) {
      throw new TypeError("Actual token usage must be non-negative integers");
    }
    this.reserved.delete(reservationId);
    this.calls += 1;
    this.inputTokens += inputTokens;
    this.outputTokens += outputTokens;
    const exceeded = this.calls > this.limits.maxCalls ||
      this.inputTokens > this.limits.maxInputTokens ||
      this.outputTokens > this.limits.maxOutputTokens ||
      this.inputTokens + this.outputTokens > this.limits.maxTotalTokens;
    return { exceeded, usage: this.snapshot() };
  }

  snapshot() {
    return { calls: this.calls, inputTokens: this.inputTokens, outputTokens: this.outputTokens,
      totalTokens: this.inputTokens + this.outputTokens, pendingReservations: this.reserved.size, limits: { ...this.limits } };
  }
}
