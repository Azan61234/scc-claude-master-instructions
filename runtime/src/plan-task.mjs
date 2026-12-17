import { selectModel } from "./model-router.mjs";
import { discoverAgents } from "./registry.mjs";

const PROTECTED_ACTIONS = new Set(["deploy", "publish", "send_message", "send_outreach", "spend_money", "delete_data", "modify_production_data", "change_access"]);

export function planTask({ task, registry, modelCatalog, previousAttempt = null }) {
  if (!task?.objective || !task?.query) throw new TypeError("task objective and query are required");
  const specialists = discoverAgents({ registry, query: task.query, domains: task.domains ?? [], limit: task.maxSpecialists ?? 3 });
  const model = selectModel({ task, catalog: modelCatalog, previousAttempt });
  const action = task.action ?? "analyze";
  const requiresApproval = PROTECTED_ACTIONS.has(action);
  return {
    status: requiresApproval ? "approval_required_before_execution" : "planned",
    objective: task.objective,
    selectedSpecialists: specialists,
    model,
    action,
    requiresApproval,
    executionStarted: false,
    note: "Planning only. No model call, external tool, write or deployment has been executed."
  };
}
