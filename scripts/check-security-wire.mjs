import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalDependencies, snapshotHash, partialDecision, findingValid, snapshotValid, FixtureReceiver } from './security-wire-reference.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const vectorRoot = 'test-vectors/security-wire-v1';
const read = (path) => readFileSync(resolve(root, path));
const load = (path) => JSON.parse(read(path).toString('utf8'));
const manifest = load(`${vectorRoot}/manifest.json`);
assert.equal(manifest.wire_profile, 'beacon-security-proto-v1');
assert.equal(manifest.format_version, 1);
const names = manifest.vectors.map((vector) => vector.name);
assert.equal(new Set(names).size, names.length, 'duplicate vector names');
assert.deepEqual(readdirSync(resolve(root, vectorRoot), { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort(), [...names].sort());
for (const [path, expected] of Object.entries(manifest.proto_sha256)) {
  assert.equal(createHash('sha256').update(read(`proto/${path}`)).digest('hex'), expected, path);
}
const requests = new Map();
const snakeFields = (value) => Array.isArray(value) ? value.map(snakeFields) :
  value && typeof value === 'object' ? Object.fromEntries(Object.entries(value)
    .map(([key, child]) => [key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`), snakeFields(child)])) : value;
for (const name of ['finding-minimal', 'finding-full']) {
  assert.ok(findingValid(snakeFields(load(`examples/wire-v1/${name}.json`))), `wire example: ${name}`);
}
assert.ok(snapshotValid(snakeFields(load('examples/wire-v1/sbom-snapshot.json'))), 'wire SBOM example hash/fields');
for (const vector of manifest.vectors) {
  assert.match(vector.name, /^[a-z0-9-]+$/);
  const folder = `${vectorRoot}/${vector.name}`;
  const request = load(`${folder}/request.json`);
  const response = load(`${folder}/response.json`);
  assert.ok(read(`${folder}/request.bin`).length > 0, vector.name);
  assert.equal(vector.type, request.findings ? 'beacon.security.v1.ExportFindingsRequest' : 'beacon.security.v1.PublishSbomRequest');
  const rejected = new FixtureReceiver().apply(request);
  const expected = (response.partial_success?.rejected ?? []).map((row) => row.event_id ?? '');
  assert.deepEqual(rejected, expected, `semantic validity: ${vector.name}`);
  assert.equal(vector.valid, rejected.length === 0, vector.name);
  const ids = request.findings?.map((finding) => finding.event_id ?? '') ?? [request.snapshot.event_id];
  const decision = partialDecision(ids, response);
  assert.ok(decision.valid, `response consistency: ${vector.name}`);
  // This fresh receiver rejects semantically invalid events, not transient
  // delivery failures. Validate policy as well as the rejected IDs/count.
  assert.deepEqual(decision.retry_event_ids, [], `rejection policy: ${vector.name}`);
  for (const row of response.partial_success?.rejected ?? []) {
    assert.equal(row.code, 'invalid_event', `rejection policy: ${vector.name}`);
  }
  requests.set(vector.name, request);
}
const hashes = load(`${vectorRoot}/snapshot-hash-v1.json`);
assert.equal(hashes.algorithm, 'beacon-security-snapshot-sha256-v1');
for (const vector of hashes.vectors) {
  assert.equal(canonicalDependencies(vector.dependencies), vector.canonical_json, vector.name);
  assert.equal(snapshotHash(vector.dependencies), vector.sha256, vector.name);
  assert.equal(snapshotHash([...vector.dependencies].reverse()), vector.sha256, `input order: ${vector.name}`);
}
for (const vector of hashes.invalid_inputs) {
  assert.throws(() => canonicalDependencies(vector.dependencies), undefined, vector.name);
}
const partials = load(`${vectorRoot}/partial-success-v1.json`);
for (const vector of partials.vectors) {
  const expected = Object.fromEntries(['valid', 'retry_event_ids', 'failed_event_ids']
    .filter((field) => Object.hasOwn(vector, field)).map((field) => [field, vector[field]]));
  assert.deepEqual(partialDecision(vector.request_event_ids, vector.response), expected, vector.name);
}
const scenarios = load(`${vectorRoot}/receiver-scenarios.json`);
assert.equal(scenarios.format_version, 1);
const normalizedInventory = (inventory) => ({ ...inventory,
  dependencies: JSON.parse(canonicalDependencies(inventory.dependencies)),
  event_ids: [...inventory.event_ids].sort(),
});
for (const scenario of scenarios.scenarios) {
  const receiver = new FixtureReceiver();
  for (const step of scenario.steps) {
    assert.ok(requests.has(step.request), `${scenario.name}: ${step.request}`);
    const rejected = receiver.apply(requests.get(step.request));
    assert.deepEqual(rejected, step.expect.rejected_event_ids, `${scenario.name}: rejection`);
    assert.deepEqual([...receiver.findings.keys()].sort(), [...step.expect.finding_event_ids].sort(), `${scenario.name}: occurrences`);
    const inventory = [...receiver.inventories.values()].map((entry) => entry.value);
    assert.deepEqual(inventory.map(normalizedInventory),
      step.expect.inventory ? [normalizedInventory(step.expect.inventory)] : [], `${scenario.name}: inventory`);
  }
}
console.log(`PASS: ${names.length} wire request semantics, ${hashes.vectors.length} hashes, ${partials.vectors.length} partial-success cases, ${scenarios.scenarios.length} receiver scenarios.`);
