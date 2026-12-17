const ASSERTION_TYPES = new Set(["status_equals", "field_equals", "text_includes"]);

function readPath(value, path) {
  return path.split(".").reduce((current, key) => current == null ? undefined : current[key], value);
}

function validateCase(testCase) {
  if (!testCase || typeof testCase.id !== "string" || !testCase.id.trim()) throw new TypeError("Each evaluation case needs an id");
  if (!testCase.input || typeof testCase.input !== "object") throw new TypeError(`Case ${testCase.id} needs input`);
  if (!Array.isArray(testCase.assertions) || testCase.assertions.length === 0) {
    throw new TypeError(`Case ${testCase.id} needs at least one assertion`);
  }
  for (const assertion of testCase.assertions) {
    if (!ASSERTION_TYPES.has(assertion.type)) throw new TypeError(`Unsupported assertion type in ${testCase.id}`);
    if (assertion.type === "field_equals" && typeof assertion.path !== "string") throw new TypeError("field_equals requires path");
    if (assertion.type === "text_includes" && typeof assertion.value !== "string") throw new TypeError("text_includes requires value");
  }
}

function checkAssertion(assertion, result) {
  if (assertion.type === "status_equals") return result?.status === assertion.value;
  if (assertion.type === "field_equals") return readPath(result, assertion.path) === assertion.value;
  const text = typeof result === "string" ? result : (result?.text ?? result?.content ?? "");
  return typeof text === "string" && text.includes(assertion.value);
}

/**
 * Deterministic evaluation runner. executeCase is injected by the caller so
 * suites can test routing, prompts or runtime workflows without hidden API calls.
 */
export async function runEvaluationSuite({ suite, executeCase, clock = () => Date.now(),
  maxCases = 100, maxDurationMs = 120_000 } = {}) {
  if (!suite || typeof suite.id !== "string" || !Array.isArray(suite.cases)) throw new TypeError("suite.id and suite.cases are required");
  if (typeof executeCase !== "function") throw new TypeError("executeCase callback is required");
  if (!Number.isInteger(maxCases) || maxCases < 1 || suite.cases.length > maxCases) throw new RangeError("suite exceeds maxCases");
  if (!Number.isInteger(maxDurationMs) || maxDurationMs < 1) throw new TypeError("maxDurationMs must be positive");
  const ids = new Set();
  const startedAt = clock();
  const results = [];
  for (const testCase of suite.cases) {
    validateCase(testCase);
    if (ids.has(testCase.id)) throw new TypeError(`Duplicate evaluation case id: ${testCase.id}`);
    ids.add(testCase.id);
    if (clock() - startedAt >= maxDurationMs) {
      results.push({ id: testCase.id, status: "skipped", reason: "suite_timeout" });
      continue;
    }
    const caseStartedAt = clock();
    try {
      const output = await executeCase(testCase.input, { caseId: testCase.id, suiteId: suite.id });
      const assertions = testCase.assertions.map(assertion => ({
        type: assertion.type, passed: checkAssertion(assertion, output)
      }));
      results.push({ id: testCase.id, status: assertions.every(item => item.passed) ? "passed" : "failed",
        durationMs: Math.max(0, clock() - caseStartedAt), assertions });
    } catch (error) {
      results.push({ id: testCase.id, status: "error", durationMs: Math.max(0, clock() - caseStartedAt),
        error: { name: error?.name ?? "Error", message: error?.message ?? "Evaluation case failed" } });
    }
  }
  const completed = results.filter(item => item.status === "passed" || item.status === "failed" || item.status === "error");
  const passed = results.filter(item => item.status === "passed").length;
  return Object.freeze({
    suiteId: suite.id, version: suite.version ?? "unversioned", startedAt,
    durationMs: Math.max(0, clock() - startedAt), total: suite.cases.length,
    completed: completed.length, passed, failed: completed.length - passed,
    skipped: results.filter(item => item.status === "skipped").length,
    passRate: completed.length ? passed / completed.length : 0,
    results
  });
}
