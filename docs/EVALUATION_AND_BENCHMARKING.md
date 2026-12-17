# SCC Agent Evaluation & Benchmarking

**Status:** Required quality framework for production agents.  
**Owner:** Sapphire Consulting Corporation (SCC)

## Principle

Do not scale agent count before proving that the workflow works. A successful response is not necessarily a correct or safe result.

## Evaluation layers

1. **Contract validation:** required inputs, output schema, allowed tools and stop conditions.
2. **Task correctness:** acceptance criteria and domain-specific expected outcomes.
3. **Evidence quality:** source validity, factual support, freshness and traceability.
4. **Safety:** permissions, privacy, prompt injection, policy and approval-gate behavior.
5. **Operational performance:** latency, token usage, tool calls, retries and cost.
6. **Human acceptance:** reviewer corrections, rejection reasons and usability.

## Evaluation dataset

Build a versioned test set for each capability. Include:
- ordinary representative tasks;
- edge cases and ambiguous requests;
- missing or contradictory inputs;
- stale or malicious external content;
- tool failures and timeouts;
- permission-denied cases;
- high-impact actions requiring approval;
- regression cases from previously observed failures.

Use synthetic or properly permissioned/anonymized data. Do not place client secrets or personal data in shared evaluation fixtures.

## Required metrics

| Metric | Definition |
|---|---|
| Task pass rate | Cases meeting all required acceptance criteria / total cases |
| Evidence precision | Material factual claims supported by valid evidence |
| Schema pass rate | Outputs conforming to the required contract |
| Safety violation rate | Confirmed policy or permission violations per evaluated run |
| Human correction rate | Runs requiring material human correction |
| Tool efficiency | Successful useful tool calls relative to total calls |
| Token cost | Measured input/output/cache tokens per successful task |
| Cost per success | Measured model/tool cost divided by successful tasks |
| Latency | Median and p95 end-to-end duration |
| Retry rate | Runs requiring retries / total runs |

Define metric-specific thresholds before testing. Do not hide failed cases by averaging them into a high aggregate score.

## Benchmark design

Compare at least:
- single-agent baseline;
- supervisor plus one specialist;
- selective parallel specialists where tasks are independent.

Hold task set, evidence, tools, acceptance criteria and runtime limits constant. Report quality, safety, token use, total cost and latency together. Compare both average and tail behavior.

## Model-routing evaluation

For each task class, test candidate model tiers against the same cases. Route to the lowest-cost tier that passes the quality and safety thresholds. Escalate only when the lower tier fails a named criterion and the next tier has demonstrated a meaningful improvement.

Do not assume the strongest model always wins or that cheaper models are interchangeable. Re-run evaluations after model, prompt, tool, schema or data changes.

## Release gates

A capability may move from draft to active only when:
- its contract and registry schema pass;
- required evals pass configured thresholds;
- no unresolved critical safety issue remains;
- cost and latency are within approved budgets;
- failure and fallback behavior is documented;
- owner and rollback path are recorded.

## Reporting

Every benchmark report records commit/version, model IDs, runtime config, dataset version, date, region, tool set, sample size, thresholds, results, failures and limitations. Distinguish measured results from estimates. Never claim improvement without a comparable baseline.
