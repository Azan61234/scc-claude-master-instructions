# SCC Runtime Foundation

This optional Node.js package is the first executable foundation for the hybrid SCC architecture.

## Requirements

- Node.js 22 or later.
- No third-party runtime dependencies in this foundation package.

## Commands

```bash
cd runtime
npm test
npm run validate:registry
```

## Implemented primitives

- Deterministic model-tier routing against the dated catalogue and environment overrides.
- Logical specialist discovery from the machine-readable registry.
- Per-task budget reservation and usage settlement.
- Payload-bound approval request verification.
- A task planning function that composes these controls without invoking a model or external tool.

## Deliberate limitations

This package does **not** yet call Anthropic, spawn Claude subagents, execute external tools, persist memory, or provide a production approval identity service. Those require provider adapters, authenticated infrastructure, storage, secrets management and operational deployment. The current code is a testable policy/control foundation with safe defaults.

Never treat a planned task as executed. The caller must supply a real provider adapter and separately enforce tool permissions before any external operation.
