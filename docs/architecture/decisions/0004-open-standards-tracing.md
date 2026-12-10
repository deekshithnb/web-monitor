# ADR-0004: W3C Trace Context and OTLP/HTTP for tracing

- **Status:** Proposed
- **Date:** 2026-12-10

## Context

Correlating frontend and backend work must work for any customer backend. The OpenTelemetry JS web SDK would exceed the browser size budget (NFR-SDK-01) **(to be measured)**.

## Decision

- **Propagation** uses W3C Trace Context (`traceparent`, `tracestate`). It is sent only to allowlisted origins (SEC-10).
- **The browser SDK** creates spans with its own lightweight code that follows OpenTelemetry semantic conventions for attribute names where applicable.
- **Backend spans** are accepted over OTLP/HTTP (JSON and protobuf), so any OpenTelemetry SDK can send them (F-INT-01).
- **No proprietary trace headers or formats.**

## Consequences

- Customers who already use OpenTelemetry can send traces to us and to another backend at the same time.
- We must maintain an OTLP receiver and stay compatible with OTLP versions.
- Sampling is head-based in the first release (F-TRC-06). Tail sampling is out of scope (OOS-05).
