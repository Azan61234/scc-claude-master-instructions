const TIERS = ["haiku", "sonnet", "opus", "fable"];

export function selectModel({ task, catalog, env = process.env, previousAttempt = null }) {
  if (!task || !catalog?.models) throw new TypeError("task and model catalog are required");

  if (task.executionMode === "deterministic") {
    return { tier: "deterministic", apiId: null, reason: "Task is marked for deterministic execution; no model call is needed." };
  }

  const complexity = task.complexity ?? "low";
  const uncertainty = task.uncertainty ?? "low";
  const risk = task.risk ?? "low";
  const valid = (value, values) => values.includes(value);
  if (!valid(complexity, ["low", "medium", "high", "exceptional"])) throw new Error("Invalid task complexity");
  if (!valid(uncertainty, ["low", "medium", "high"])) throw new Error("Invalid task uncertainty");
  if (!valid(risk, ["low", "medium", "high", "critical"])) throw new Error("Invalid task risk");

  let tier = "haiku";
  let reason = "Low-complexity, low-uncertainty task: use the efficient tier.";

  if (complexity === "medium" || uncertainty === "medium") {
    tier = "sonnet";
    reason = "Moderate reasoning need: use the balanced execution tier.";
  }
  if (complexity === "high" || complexity === "exceptional" || uncertainty === "high" || risk === "high" || risk === "critical") {
    tier = "opus";
    reason = "Complexity, uncertainty or impact warrants stronger reasoning.";
  }
  if (previousAttempt?.tier === "opus" && previousAttempt?.verifierPassed === false) {
    tier = "fable";
    reason = "Escalated after an Opus attempt failed its verifier.";
  }
  if (previousAttempt?.tier === "fable") {
    throw new Error("Fable is the terminal tier; stop, revise inputs or request human review.");
  }
  if (task.requestedTier) {
    if (!TIERS.includes(task.requestedTier)) throw new Error("Invalid requested model tier");
    const requestedIndex = TIERS.indexOf(task.requestedTier);
    const selectedIndex = TIERS.indexOf(tier);
    if (requestedIndex > selectedIndex) {
      tier = task.requestedTier;
      reason = "User or runtime policy explicitly requested a higher tier.";
    }
  }

  const model = catalog.models[tier];
  if (!model?.api_id) throw new Error(`No API model ID configured for tier: ${tier}`);
  const envKey = catalog.override_environment_variables?.[tier];
  const apiId = envKey && env[envKey] ? env[envKey] : model.api_id;
  return { tier, apiId, reason };
}
