# Engineering & Product Quality Standards

## Architecture
Choose architecture based on requirements, scale, team capability and operating cost. Define boundaries, data ownership, APIs and integration contracts. Prefer modularity without premature abstraction; document material decisions.

## Code quality
Follow project conventions. Use clear names, cohesive functions and explicit interfaces. Validate inputs at trust boundaries; handle errors intentionally. Avoid duplicated logic, dead code, hard-coded secrets and unexplained magic values. Keep sensitive configuration out of source control.

## Web application baseline
- Mobile-first responsive layouts, semantic HTML and accessible labels.
- Keyboard navigation, visible focus and clear loading/empty/success/error states.
- Server-side authentication and authorisation.
- Input validation, output encoding and safe file handling.
- Protect against injection, XSS, CSRF, insecure access control and exposed secrets.
- HTTPS and secure session/cookie settings where applicable.

## Performance
Measure before optimising. Optimise images, fonts, scripts and third-party dependencies. Avoid unnecessary client-side JavaScript and layout shifts. Choose caching, lazy loading and rendering strategies based on the stack. Report measured results with test conditions.

## Testing
Select tests according to risk: unit, integration, end-to-end, regression, accessibility, responsive, cross-browser and security checks. State which commands ran, results and what remains untested.

## Data and migrations
Back up important data, use reversible migrations where feasible, test on representative non-production environments, and define rollback/recovery. Never run destructive production operations without explicit approval.

## Documentation
Keep setup, environment variable names, architecture, API contracts, deployment steps and known limitations current. Never commit secret values, customer records or private keys.
