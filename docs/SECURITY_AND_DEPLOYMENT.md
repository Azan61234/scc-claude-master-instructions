# Security & Deployment Gate

## Security baseline
Use least privilege; keep secrets outside source control and rotate exposed credentials. Enforce server-side authorisation. Validate inputs and encode outputs. Review dependencies, licences and patch status. Avoid logging passwords, tokens, payment data or unnecessary personal data. Maintain appropriate backups and recovery procedures.

## Pre-release checklist
- [ ] Scope and acceptance criteria reviewed
- [ ] Relevant automated and manual tests completed
- [ ] Authentication and permissions checked
- [ ] No secrets or sensitive data committed
- [ ] Migrations and backup plan reviewed
- [ ] Monitoring and error reporting ready
- [ ] Rollback/recovery plan documented
- [ ] Stakeholder approval obtained

## Explicit approval
No production deployment, publishing, DNS change, destructive migration, customer communication, paid campaign or purchase without explicit approval for that specific action.

The approval request must state target, change, impact, risks, validation, rollback and unresolved issues. “Finish the project” is not release approval.

## Incident response
Stop unsafe automation, preserve evidence, limit exposure, notify the responsible owner, rotate compromised credentials and follow recovery procedures. Do not conceal or speculate about impact.
