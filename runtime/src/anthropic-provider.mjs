const DEFAULT_TIMEOUT_MS = 60_000;

export function createAnthropicProvider({ client, defaultTimeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!client?.messages?.create) throw new TypeError("An Anthropic-compatible client with messages.create is required");
  if (!Number.isInteger(defaultTimeoutMs) || defaultTimeoutMs < 1) throw new TypeError("defaultTimeoutMs must be a positive integer");

  return {
    async createMessage(request, { signal, timeoutMs = defaultTimeoutMs } = {}) {
      if (!request?.model || !Array.isArray(request.messages) || !Number.isInteger(request.max_tokens) || request.max_tokens < 1) {
        throw new TypeError("model, messages and a positive max_tokens value are required");
      }
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1) throw new TypeError("timeoutMs must be a positive integer");
      const response = await client.messages.create(request, { signal, timeout: timeoutMs, maxRetries: 0 });
      return {
        id: response.id,
        requestId: response._request_id ?? null,
        model: response.model,
        role: response.role,
        content: response.content ?? [],
        stopReason: response.stop_reason ?? null,
        usage: {
          inputTokens: response.usage?.input_tokens ?? 0,
          outputTokens: response.usage?.output_tokens ?? 0
        }
      };
    }
  };
}

export async function createAnthropicProviderFromEnv({ env = process.env, defaultTimeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is required; configure it in the runtime secret manager");
  let sdk;
  try {
    sdk = await import("@anthropic-ai/sdk");
  } catch {
    throw new Error("Anthropic SDK is not installed. Install the runtime peer dependency: npm install @anthropic-ai/sdk");
  }
  const Anthropic = sdk.default;
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 0, timeout: defaultTimeoutMs });
  return createAnthropicProvider({ client, defaultTimeoutMs });
}
