// Phase 2 contract checks. Run: node docs/phase-2/tools/validate-contracts.mjs
// Why a script: the contracts are meant to be machine-readable, so they are
// checked rather than only reviewed. No dependencies (repo has no Ajv/YAML
// parser); the validator below implements just the JSON Schema keywords the
// v1 batch schema uses. Phase 3 replaces it with Ajv in CI.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../contracts");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const schema = JSON.parse(read("schemas/telemetry-batch.v1.schema.json"));
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) failures++; };

function resolveRef(ref) {
  if (!ref.startsWith("#/")) throw new Error(`external $ref not supported: ${ref}`);
  return ref.slice(2).split("/").reduce((node, key) => node[key], schema);
}

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
const typeMatches = (v, t) => t === typeOf(v) || (t === "number" && typeof v === "number");

function validate(s, v, at, errors) {
  if (s.$ref) return validate(resolveRef(s.$ref), v, at, errors);
  if (s.type && ![].concat(s.type).some((t) => typeMatches(v, t))) return errors.push(`${at}: expected ${s.type}`);
  if ("const" in s && v !== s.const) errors.push(`${at}: expected const ${s.const}`);
  if (s.enum && !s.enum.includes(v)) errors.push(`${at}: ${JSON.stringify(v)} not in enum`);
  if (typeof v === "string") {
    if (s.pattern && !new RegExp(s.pattern).test(v)) errors.push(`${at}: pattern ${s.pattern}`);
    if (s.maxLength != null && v.length > s.maxLength) errors.push(`${at}: longer than ${s.maxLength}`);
  }
  if (typeof v === "number") {
    if (s.minimum != null && v < s.minimum) errors.push(`${at}: < ${s.minimum}`);
    if (s.maximum != null && v > s.maximum) errors.push(`${at}: > ${s.maximum}`);
    if (s.exclusiveMinimum != null && v <= s.exclusiveMinimum) errors.push(`${at}: <= ${s.exclusiveMinimum}`);
  }
  if (Array.isArray(v)) {
    if (s.minItems != null && v.length < s.minItems) errors.push(`${at}: fewer than ${s.minItems} items`);
    if (s.maxItems != null && v.length > s.maxItems) errors.push(`${at}: more than ${s.maxItems} items`);
    if (s.items) v.forEach((item, i) => validate(s.items, item, `${at}/${i}`, errors));
  }
  if (typeOf(v) === "object") {
    const keys = Object.keys(v);
    for (const r of s.required ?? []) if (!(r in v)) errors.push(`${at}: missing ${r}`);
    if (s.maxProperties != null && keys.length > s.maxProperties) errors.push(`${at}: too many properties`);
    for (const k of keys) {
      if (s.propertyNames) validate(s.propertyNames, k, `${at}/${k}(name)`, errors);
      if (s.properties?.[k]) validate(s.properties[k], v[k], `${at}/${k}`, errors);
      else if (s.additionalProperties === false) errors.push(`${at}: unexpected property ${k}`);
      else if (typeof s.additionalProperties === "object") validate(s.additionalProperties, v[k], `${at}/${k}`, errors);
    }
  }
  for (const sub of s.allOf ?? []) {
    if (sub.if) {
      const probe = [];
      validate(sub.if, v, at, probe);
      if (probe.length === 0 && sub.then) validate(sub.then, v, at, errors);
    } else validate(sub, v, at, errors);
  }
  return errors;
}

// 1. Examples must validate.
for (const file of fs.readdirSync(path.join(root, "examples"))) {
  const errors = validate(schema, JSON.parse(read(`examples/${file}`)), "", []);
  check(errors.length === 0, `examples/${file} validates${errors.length ? ": " + errors.join("; ") : ""}`);
}

// 2. Negative cases must fail strict validation (proves the schema is not vacuous).
// Note: production ingest runs Ajv with removeAdditional, so *unknown properties*
// (e.g. a client-sent org_id) are stripped rather than rejected; the schema still
// has to exclude them, which is what these checks prove.
const base = JSON.parse(read("examples/browser-batch.json"));
const mutate = (fn) => { const b = structuredClone(base); fn(b); return b; };
const negatives = {
  "secret key in body": (b) => { b.key = ["sk", "live", "0".repeat(24)].join("_"); }, // built at runtime so secret scanners skip this fake key
  "org_id supplied by client (stripped at ingest)": (b) => { b.events[0].org_id = "x"; },
  "unknown event type": (b) => { b.events[0].type = "session_replay"; },
  "web_vital missing rating": (b) => { delete b.events[1].data.rating; },
  "http_request bad outcome": (b) => { b.events[2].data.outcome = "weird"; },
  "graphql variables attempted (stripped at ingest)": (b) => { b.events[2].data.graphql_variables = { email: "a@b.c" }; },
  "span without trace ids": (b) => { b.events[0] = { id: b.events[0].id, type: "span", ts: b.events[0].ts, data: { name: "x", kind: "internal", start_ts: b.events[0].ts, duration_ms: 1 } }; },
  "too many attrs": (b) => { b.events[4].attrs = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`k${i}`, i])); },
  "bad schema major": (b) => { b.schema = "2.0"; },
  "501 events": (b) => { b.events = Array.from({ length: 501 }, () => b.events[4]); },
};
for (const [name, fn] of Object.entries(negatives)) {
  check(validate(schema, mutate(fn), "", []).length > 0, `rejects: ${name}`);
}

// 3. OpenAPI files: every local $ref target exists; external refs resolve to files.
for (const file of fs.readdirSync(path.join(root, "openapi"))) {
  const text = read(`openapi/${file}`);
  const refs = [...text.matchAll(/\$ref:\s*"([^"]+)"/g)].map((m) => m[1]);
  const missing = refs.filter((ref) => {
    if (ref.startsWith("#/components/")) {
      const name = ref.split("/").pop();
      return !new RegExp(`^ {4}${name}:`, "m").test(text);
    }
    return !fs.existsSync(path.join(root, "openapi", ref));
  });
  check(missing.length === 0 && refs.length > 0, `openapi/${file}: ${refs.length} $refs resolve${missing.length ? "; missing " + [...new Set(missing)].join(", ") : ""}`);
  const ops = [...text.matchAll(/operationId:\s*(\w+)/g)].map((m) => m[1]);
  check(new Set(ops).size === ops.length, `openapi/${file}: ${ops.length} unique operationIds`);
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll contract checks passed");
process.exit(failures ? 1 : 0);
