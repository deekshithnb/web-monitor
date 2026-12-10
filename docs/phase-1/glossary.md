# Glossary

| Term | Meaning in this project |
| --- | --- |
| Organization | Top-level tenant (a customer company). Owns projects, members and settings. |
| Project | A unit of configuration and credentials inside an organization (usually one product or team). |
| Application | A deployable frontend or backend reporting into a project (e.g. "storefront", "admin"). |
| Environment | Deployment stage of an application: development, QA, staging, production, or custom. |
| Release | Version identifier of a deployed build (semver, commit SHA or both). |
| Event | One telemetry record with the common envelope ([product requirements §5](product-requirements.md#5-event-categories)). |
| EPS | Events per second accepted by ingest. "Design EPS" includes the 3× planning headroom. |
| Session | Anonymous browsing session identified by a random, rotating id (PRV-05). Not a user. |
| Page view | A document load or a client-side route change (M-11). |
| Route template | URL path with variable segments replaced (e.g. `/product/[slug]`, `/api/orders/:id`). |
| p75 / p95 | 75th / 95th percentile: 75% / 95% of measurements are at or below this value. Web Vitals are assessed at p75. |
| Core Web Vitals | LCP, INP, CLS as defined by web.dev and the W3C specifications. |
| Attribution | Extra data explaining a vital (e.g. the LCP element, the slow interaction's target). |
| Issue | A group of error events sharing a fingerprint. |
| Fingerprint | Hash of normalized error type, message and top stack frames used for grouping. |
| Symbolication | Mapping minified stack frames to original source using source maps. |
| Span / trace | A timed operation / a tree of spans sharing a trace id (W3C Trace Context). |
| OTLP | OpenTelemetry Protocol, used for receiving spans from backends. |
| Public key (`pk_`) | Write-only browser ingest credential; not secret (SEC-01). |
| Secret key (`sk_`) | Server-side ingest credential; never in browsers (SEC-03). |
| Same-origin proxy | Customer-side route that forwards the SDK script and telemetry through the customer's own domain (F-SDK-08). |
| Consent adapter | Integrator-provided object reporting consent state to the SDK (PRV-20…25). |
| Rollup / aggregate | Pre-computed per-minute or per-hour summaries used by dashboards and alerts. |
| Scrubbing / masking | Removing or replacing sensitive values (MASK rules). |
| Modular monolith | One deployable with internal modules and enforced boundaries (ADR-0001). |
| Prototype (R1) | This repository's current code: `src/monitor.ts`, `server.mjs`, `lib/`. |
| Pilot (R2) | The first integration target application (Next.js storefront). |
| DC-1…DC-5 | Data classes from [privacy §1](privacy-and-security-requirements.md#1-data-classification). |
| Must / Should / Could / Won't | MoSCoW priority; Must = first release (MVP). |
