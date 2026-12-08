// Offline fixture oracle, not a network receiver or production storage model.
import { createHash } from 'node:crypto';

const has = (object, key) => Object.hasOwn(object, key);
const sortedObject = (value) => Array.isArray(value) ? value.map(sortedObject) :
  value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort()
    .map((key) => [key, sortedObject(value[key])])) : value;
const json = (value) => JSON.stringify(sortedObject(value));
const digest = (value) => createHash('sha256').update(value).digest('hex');
const hashPattern = /^[0-9a-f]{64}$/;
const statuses = new Set(['unknown', 'no_evidence', 'suspected']);

export function canonicalDependencies(rows) {
  const encoded = rows.map((row) => {
    if (typeof row.name !== 'string' || row.name.length === 0) throw new Error('Invalid component name');
    const component = {};
    for (const key of ['artifact_sha256', 'identity_hash', 'name', 'version']) {
      if (key === 'name' || key === 'version' || has(row, key)) {
        const value = has(row, key) ? row[key] : '';
        if (typeof value !== 'string') throw new Error(`Invalid component ${key}`);
        for (const point of value) {
          const code = point.codePointAt(0);
          if (code >= 0xD800 && code <= 0xDFFF) throw new Error('Invalid Unicode scalar');
        }
        component[key] = value;
      }
    }
    return Buffer.from(json(component), 'utf8');
  }).sort(Buffer.compare);
  return `[${encoded.map((value) => value.toString('utf8')).join(',')}]`;
}

export const snapshotHash = (rows) => digest(canonicalDependencies(rows));

function positiveInt64(value) {
  try {
    if (typeof value !== 'string' && !Number.isSafeInteger(value)) return false;
    const number = BigInt(value);
    return number > 0n && number <= 9223372036854775807n;
  } catch { return false; }
}

const nonempty = (value) => typeof value === 'string' && value.length > 0;
// ProtoJSON null means unset, whereas {} is a present, empty message.
const messagePresent = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const componentValid = (value) => nonempty(value.name) &&
  typeof (value.version ?? '') === 'string' &&
  ['identity_hash', 'artifact_sha256'].every((key) => !has(value, key) || typeof value[key] === 'string');

function contextValid(context) {
  return context?.resource?.attributes?.some((entry) =>
    entry.key === 'service.name' && nonempty(entry.value?.string_value));
}

export function findingValid(finding) {
  const trace = finding.trace ?? {};
  return nonempty(finding.event_id) && positiveInt64(finding.time_unix_nano ?? 0) &&
    nonempty(finding.instance_id) && nonempty(finding.finding_id) &&
    finding.fingerprint_version === 1 && nonempty(finding.rule) &&
    messagePresent(finding.sink) && messagePresent(finding.coverage) &&
    messagePresent(finding.attack_evidence) && statuses.has(finding.attack_evidence.status) &&
    typeof (finding.attack_evidence.reason ?? '') === 'string' &&
    (!finding.component || componentValid(finding.component)) &&
    (!trace.trace_id || /^[0-9a-f]{32}$/.test(trace.trace_id)) &&
    (!trace.span_id || /^[0-9a-f]{16}$/.test(trace.span_id)) &&
    Number.isInteger(trace.trace_flags ?? 0) && (trace.trace_flags ?? 0) >= 0 &&
    (trace.trace_flags ?? 0) <= 255;
}

export function snapshotValid(snapshot) {
  const multipart = has(snapshot, 'part_count') || has(snapshot, 'part_index');
  return nonempty(snapshot.event_id) && nonempty(snapshot.collection_id) &&
    positiveInt64(snapshot.time_unix_nano ?? 0) && nonempty(snapshot.instance_id) &&
    hashPattern.test(snapshot.snapshot_hash ?? '') &&
    (!has(snapshot, 'started_at_unix_nano') || positiveInt64(snapshot.started_at_unix_nano)) &&
    (snapshot.dependencies ?? []).every(componentValid) &&
    (!multipart || (Number.isInteger(snapshot.part_index) && Number.isInteger(snapshot.part_count) &&
      snapshot.part_count >= 2 && snapshot.part_index >= 0 && snapshot.part_index < snapshot.part_count)) &&
    (multipart || snapshotHash(snapshot.dependencies ?? []) === snapshot.snapshot_hash);
}

export function partialDecision(eventIds, response) {
  const partial = response.partial_success ?? {};
  const rows = partial.rejected ?? [];
  const ids = rows.map((row) => row.event_id ?? '');
  const valid = (partial.rejected_events ?? 0) === rows.length &&
    new Set(ids).size === ids.length && ids.every((id) => eventIds.includes(id));
  return valid ? { valid, retry_event_ids: rows.filter((row) => row.retryable).map((row) => row.event_id),
    failed_event_ids: rows.filter((row) => !row.retryable).map((row) => row.event_id) } : { valid };
}

// The state is bounded by the small, committed test scenario. Implementations
// must define their own authenticated storage, assembly budgets and expiry.
export class FixtureReceiver {
  findings = new Map();
  parts = new Map();
  inventories = new Map();

  apply(request) {
    if (!contextValid(request.context)) throw new Error('invalid request context');
    if (has(request, 'findings')) return this.findingBatch(request.findings);
    return this.snapshot(request.snapshot);
  }

  findingBatch(findings) {
    if (!findings.length || new Set(findings.map((row) => row.instance_id)).size !== 1) {
      throw new Error('invalid finding batch');
    }
    const rejected = [];
    for (const finding of findings) {
      const id = finding.event_id ?? '';
      const previous = this.findings.get(id);
      if (!findingValid(finding) || (previous && previous !== json(finding))) rejected.push(id);
      else this.findings.set(id, json(finding));
    }
    return rejected;
  }

  snapshot(snapshot) {
    const id = snapshot.event_id ?? '';
    if (!snapshotValid(snapshot)) return [id];
    const instance = snapshot.instance_id;
    const previous = this.inventories.get(instance);
    if (previous && BigInt(snapshot.time_unix_nano) < BigInt(previous.time)) return [];
    const key = json([instance, snapshot.collection_id]);
    const collection = this.parts.get(key) ?? new Map();
    const index = snapshot.part_index ?? 0;
    const duplicate = collection.get(index);
    if (duplicate) return json(duplicate) === json(snapshot) ? [] : [id];
    const first = collection.values().next().value;
    const metadata = ['time_unix_nano', 'started_at_unix_nano', 'uptime_ms', 'part_count', 'snapshot_hash'];
    if (first && metadata.some((field) => has(first, field) !== has(snapshot, field) || first[field] !== snapshot[field])) {
      return [id];
    }
    collection.set(index, structuredClone(snapshot));
    this.parts.set(key, collection);
    if (collection.size !== (snapshot.part_count ?? 1)) return [];
    const ordered = [...collection.entries()].sort(([a], [b]) => a - b).map(([, value]) => value);
    const dependencies = ordered.flatMap((part) => part.dependencies ?? []);
    if (snapshotHash(dependencies) !== snapshot.snapshot_hash) {
      collection.delete(index);
      return [id];
    }
    this.inventories.set(instance, { time: snapshot.time_unix_nano, value: {
      instance_id: instance, collection_id: snapshot.collection_id, dependencies,
      snapshot_hash: snapshot.snapshot_hash, event_ids: ordered.map((part) => part.event_id),
    } });
    return [];
  }
}
