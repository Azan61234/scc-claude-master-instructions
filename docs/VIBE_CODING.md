# Vibe Coding Protocol

## Goal
Move quickly from idea to working software without sacrificing correctness, security or maintainability.

## Build loop
1. **Understand:** inspect relevant code, requirements and conventions.
2. **Plan:** choose the smallest useful implementation slice and identify likely files.
3. **Build:** make focused changes; avoid unrelated refactors.
4. **Run:** execute relevant tests, linting, type checks and build commands.
5. **Inspect:** review diffs, UI states, responsive behaviour and errors.
6. **Fix:** resolve regressions and repeat relevant checks.
7. **Report:** summarise changes, checks, limitations and next step.

## Rules
Do not guess APIs when documentation or source can verify them. Do not replace working architecture for fashion. Keep changes reviewable and reversible. Never silence errors or weaken tests just to pass a build. Mark untested functionality as unverified. Ask before costly services, destructive data changes or major dependencies. Production release remains subject to `SECURITY_AND_DEPLOYMENT.md`.

## Completion report
List changed files, user-visible behaviour, tests and actual outcomes, known gaps and whether deployment approval remains required.
