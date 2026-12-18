import { payloadHash, verifyApproval } from "./approval.mjs";

const NAME = /^[a-z][a-z0-9_]{1,63}$/;

function validateSchema(schema, value, path = "input") {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) throw new TypeError("Tool inputSchema must be a JSON Schema object");
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError(`${path} must be an object`);
    for (const key of schema.required ?? []) if (!(key in value)) throw new TypeError(`${path}.${key} is required`);
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) if (!(key in (schema.properties ?? {}))) throw new TypeError(`${path}.${key} is not allowed`);
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (key in value) validateSchema(child, value[key], `${path}.${key}`);
    }
    return;
  }
  if (schema.type === "string" && typeof value !== "string") throw new TypeError(`${path} must be a string`);
  if (schema.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) throw new TypeError(`${path} must be a finite number`);
  if (schema.type === "integer" && !Number.isInteger(value)) throw new TypeError(`${path} must be an integer`);
  if (schema.type === "boolean" && typeof value !== "boolean") throw new TypeError(`${path} must be a boolean`);
  if (schema.type === "array" && !Array.isArray(value)) throw new TypeError(`${path} must be an array`);
  if (schema.enum && !schema.enum.includes(value)) throw new TypeError(`${path} is not an allowed value`);
}

export function createToolRegistry(definitions = []) {
  if (!Array.isArray(definitions)) throw new TypeError("Tool definitions must be an array");
  const tools = new Map();
  for (const tool of definitions) {
    if (!tool || !NAME.test(tool.name ?? "") || tools.has(tool.name)) throw new TypeError("Tool names must be unique and match the safe naming pattern");
    if (!tool.description || !tool.inputSchema || typeof tool.execute !== "function") throw new TypeError(`Tool ${tool.name} requires description, inputSchema and execute`);
    if (!["read", "write"].includes(tool.effect)) throw new TypeError(`Tool ${tool.name} effect must be read or write`);
    if (tool.effect === "write" && (typeof tool.target !== "string" || !tool.target.trim())) throw new TypeError(`Write tool ${tool.name} requires a fixed target scope`);
    tools.set(tool.name, Object.freeze({ ...tool }));
  }
  return {
    get(name) { return tools.get(name); },
    definitions({ allowedTools = [] } = {}) {
      const allowed = new Set(allowedTools);
      return [...tools.values()].filter(tool => allowed.has(tool.name)).map(tool => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema
      }));
    },
    names() { return [...tools.keys()]; }
  };
}

export async function dispatchToolCall({ toolCall, registry, allowedTools = [], approvalRequest = null, approval = null, approvalStore = null, approvalContext = null, requireDurableApproval = false, now = Date.now() }) {
  const tool = registry?.get?.(toolCall?.name);
  if (!tool) return { status: "denied", reason: "unknown_tool" };
  if (!allowedTools.includes(tool.name)) return { status: "denied", reason: "tool_not_allowlisted" };
  try {
    validateSchema(tool.inputSchema, toolCall.input);
  } catch (error) {
    return { status: "invalid_input", reason: error.message };
  }
  if (tool.effect === "write") {
    if (!approvalRequest || approvalRequest.action !== `tool:${tool.name}` || approvalRequest.target !== tool.target) {
      return { status: "approval_required", reason: "write_tool_requires_matching_action_target_and_payload_approval" };
    }
    const exactPayloadHash = payloadHash({ toolName: tool.name, input: toolCall.input });
    if (approvalStore) {
      const principalId = approvalContext?.principalId;
      if (typeof principalId !== "string" || !principalId.trim() ||
          typeof approvalContext?.tenantId !== "string" || !approvalContext.tenantId.trim() ||
          typeof approvalContext?.projectId !== "string" || !approvalContext.projectId.trim()) {
        return { status: "approval_required", reason: "authenticated_approval_context_required" };
      }
      const consumed = await approvalStore.consume({
        tenantId: approvalContext.tenantId,
        projectId: approvalContext.projectId,
        requestId: approvalRequest.requestId,
        consumerId: principalId,
        action: approvalRequest.action,
        target: approvalRequest.target,
        payloadHash: exactPayloadHash
      });
      if (consumed.status !== "consumed") {
        return { status: "approval_required", reason: "durable_approval_" + consumed.status };
      }
    } else {
      if (requireDurableApproval) {
        return { status: "approval_required", reason: "durable_approval_store_required" };
      }
      const check = verifyApproval({
        request: approvalRequest,
        approval,
        payload: { toolName: tool.name, input: toolCall.input },
        now
      });
      if (!check.valid) return { status: "approval_required", reason: check.reason };
    }
  }
  const result = await tool.execute(toolCall.input);
  return { status: "executed", result };
}
