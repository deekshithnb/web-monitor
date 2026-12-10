# Assumptions and Open Questions

Single register for Phase 1. Other documents reference these IDs.

## Assumptions

| ID | Assumption | Impact if wrong | Validate by | Owner |
| --- | --- | --- | --- | --- |
| AS-01 | The first customer is the pilot storefront (Next.js 16, AWS Amplify); the product must still serve any browser application | Pilot-specific shortcuts leak into the core | Design reviews against NFR-MNT-06 | Tech lead |
| AS-02 | Self-hosted, single-organization deployments come first; SaaS multi-org later | Under-investment in tenant administration UI | OQ-03 | Product owner |
| AS-03 | Browser support = last 2 majors of Chrome, Edge, Firefox, Safari (incl. iOS), Samsung Internet | Missing customers on older browsers | Customer interviews | Product owner |
| AS-04 | Consent banners and CMPs are the integrator's responsibility; the SDK enforces the state its adapter reports | Product perceived as non-compliant | Legal review (OQ-09) | Product + legal |
| AS-05 | Capacity scenario inputs are hypothetical (no measured traffic) | Wrong sizing and cost | CAP-V1…V6 | Tech lead |
| AS-06 | A team of 2–4 engineers builds the first release | Architecture too complex for the team (hence ADR-0001) | Staffing plan | Engineering manager |
| AS-07 | Customers accept running PostgreSQL + ClickHouse (or a managed equivalent) | Adoption friction for small customers | Interviews; TimescaleDB adapter option (ADR-0002) | Product owner |
| AS-08 | Request and response bodies are never needed for diagnosis | Some API issues harder to debug | Customer feedback after pilot | Product owner |
| AS-09 | Head-based sampling is sufficient in the first release | Rare slow traces missed | Pilot usage | Tech lead |
| AS-10 | The prototype code (R1, pilot branch) is reused for logic, not structure | Rework estimate wrong | Phase 2 planning | Tech lead |

## Open questions and decisions required

| ID | Question | Why it matters | Blocks | Owner |
| --- | --- | --- | --- | --- |
| OQ-01 | Product name and npm package scope | Package names, domains, docs | Phase 2 SDK packaging | Product owner |
| OQ-02 | Licence model: open source, open core or proprietary | Choice of dependencies (TimescaleDB TSL, SSPL), contributions, distribution | First public release | Leadership |
| OQ-03 | Is SaaS multi-org within 12 months? | Scope of F-TEN-07, billing, residency | Phase 2 tenant design | Leadership |
| OQ-04 | Which notification channels are mandatory for the first release (beyond email, Slack, webhook)? | Alerting scope | Alerting phase | Product owner |
| OQ-05 | Pilot measured traffic: DAU, sessions, pages per session, API calls per page, hourly curve | Replaces hypothetical capacity inputs | Phase 2 sizing sign-off | Pilot owner |
| OQ-06 | Target hosting for the first production deployment (VM on which provider, or on-premises) | Deployment docs, backup tooling | Phase 2 infrastructure | Tech lead |
| OQ-07 | Is the same-origin proxy acceptable to all target customers, or is a direct-to-collector mode with public keys required from day one? | Origin checks, CORS, docs | Phase 2 ingest design | Product owner |
| OQ-08 | Controller vs processor roles (self-hosted vs SaaS); DPA template | Legal basis of the product | Production data collection | Legal |
| OQ-09 | Is consent required for RUM without identifiers in the pilot's markets? The pilot enables analytics by default outside consent-prompt regions | Consent defaults (PRV-20/25/27) | Pilot production rollout | Legal + pilot owner |
| OQ-10 | Default for `bufferWhilePending` | Data completeness vs privacy | SDK consent implementation | Product + legal |
| OQ-11 | Is hashed user id (PRV-05b) needed in the first release? | Scope and privacy exposure | SDK design | Product owner |
| OQ-12 | Required data-residency regions for SaaS | Deployment topology | SaaS planning | Product + legal |
| OQ-13 | Who owns the decommission of Faro and New Relic in the pilot (INV-D1…D7), and when? | Avoid three tools coexisting | Pilot rollout | Pilot owner |
| OQ-14 | Which serverless / SSR platforms must the server SDK support (Amplify, Vercel, Lambda, Cloudflare Workers)? Environment variables must be passed through (INV-F01) | NFR-SRV-03 scope | Server SDK design | Tech lead |
