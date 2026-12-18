import { payloadHash, verifyApproval } from "./approval.mjs";
import { executeIdempotentSideEffect } from "./idempotent-side-effect.mjs";

const NAME = /^[a-z][a-z0-9_]{1,63}$/;
const registryInternals = new WeakMap();

function validateSchema(schema, value, path = "input") {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) throw new TypeError("Tool inputSchema must be a JSON Schema object");
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
      throw new TypeError(`${path} must be a plain object`);
    }
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) throw new TypeError(`${path}.${key} is required`);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(schema.properties ?? {}, key)) throw new TypeError(`${path}.${key} is not allowed`);
      }
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (Object.hasOwn(value, key)) validateSchema(child, value[key], `${path}.${key}`);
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

function requiredContextText(context, key) {
  const value = context?.[key];
  if (typeof value !== "string" || !value.trim() || value.length > 256) return false;
  return true;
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
  const registry = Object.freeze({
    // Public lookup intentionally exposes metadata only. The executable adapter
    // remains private to dispatchToolCall so callers cannot bypass write policy.
    get(name) {
      const tool = tools.get(name);
      if (!tool) return undefined;
      const { execute, ...metadata } = tool;
      return Object.freeze(metadata);
    },
    definitions({ allowedTools = [] } = {}) {
      const allowed = new Set(allowedTools);
      return [...tools.values()].filter(tool => allowed.has(tool.name)).map(tool => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema
      }));
    },
    names() { return [...tools.keys()]; }
  });
  registryInternals.set(registry, tools);
  return registry;
}

/**
 * The only supported production dispatch path for write tools. Reads remain
 * direct, allowlisted calls; writes require approval and the durable side-effect
 * ledger, and the provider is called only after the final approval gate succeeds.
 */
export async function dispatchToolCall({
  toolCall, registry, allowedTools = [], approvalRequest = null, approval = null,
  approvalStore = null, approvalContext = null, requireDurableApproval = true,
  sideEffectStore = null, executionContext = null, now = Date.now()
}) {
  const tool = registry && typeof registry === "object" ? registryInternals.get(registry)?.get(toolCall?.name) : undefined;
  if (!tool) return { status: "denied", reason: "unknown_tool" };
  if (!allowedTools.includes(tool.name)) return { status: "denied", reason: "tool_not_allowlisted" };
  try {
    validateSchema(tool.inputSchema, toolCall.input);
  } catch (error) {
    return { status: "invalid_input", reason: error.message };
  }

  if (tool.effect !== "write") {
    const result = await tool.execute(toolCall.input);
    return { status: "executed", result };
  }

  if (!approvalRequest || approvalRequest.action !== `tool:${tool.name}` ||
      approvalRequest.target !== tool.target || typeof approvalRequest.requestId !== "string" ||
      !approvalRequest.requestId.trim()) {
    return { status: "approval_required", reason: "write_tool_requires_matching_action_target_and_request" };
  }
  if (requireDurableApproval && !approvalStore) {
    return { status: "approval_required", reason: "durable_approval_store_required" };
  }
  if (!sideEffectStore) {
    return { status: "write_pipeline_required", reason: "durable_side_effect_store_required" };
  }
  if (tool.supportsIdempotency !== true) {
    return { status: "write_pipeline_required", reason: "downstream_idempotency_contract_required" };
  }
  const requiredExecutionFields = ["tenantId", "projectId", "planId", "taskId", "workerId", "idempotencyKey"];
  if (requiredExecutionFields.some(key => !requiredContextText(executionContext, key)) ||
      !/^[1-9][0-9]*$/.test(String(executionContext?.fencingToken ?? ""))) {
    return { status: "write_pipeline_required", reason: "trusted_fenced_execution_context_required" };
  }

  if (approvalStore) {
    const principalId = approvalContext?.principalId;
    if (!requiredContextText(approvalContext, "tenantId") ||
        !requiredContextText(approvalContext, "projectId") ||
        !requiredContextText(approvalContext, "principalId")) {
      return { status: "approval_required", reason: "authenticated_approval_context_required" };
    }
    if (approvalContext.tenantId !== executionContext.tenantId ||
        approvalContext.projectId !== executionContext.projectId) {
      return { status: "approval_required", reason: "approval_execution_scope_mismatch" };
    }
    void principalId;
  } else if (requireDurableApproval) {
    return { status: "approval_required", reason: "durable_approval_store_required" };
  }

  const exactPayload = { toolName: tool.name, input: toolCall.input };
  const exactPayloadHash = payloadHash(exactPayload);
  const result = await executeIdempotentSideEffect({
    store: sideEffectStore,
    tool,
    input: toolCall.input,
    ...executionContext,
    beforeExecute: async () => {
      if (approvalStore) {
        return approvalStore.consume({
          tenantId: approvalContext.tenantId,
          projectId: approvalContext.projectId,
          requestId: approvalRequest.requestId,
          consumerId: approvalContext.principalId,
          action: approvalRequest.action,
          target: approvalRequest.target,
          payloadHash: exactPayloadHash
        });
      }
      const check = verifyApproval({
        request: approvalRequest,
        approval,
        payload: exactPayload,
        now
      });
      return check.valid ? { status: "consumed" } : { status: "denied", reason: check.reason };
    }
  });
  if (result.status === "executed") return { status: "executed", result: result.result };
  if (result.status === "blocked") return { status: "approval_required", reason: "approval_" + result.reason };
  return result;
}
