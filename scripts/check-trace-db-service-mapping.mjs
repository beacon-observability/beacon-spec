import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { system_aliases, cases } = JSON.parse(
  readFileSync(new URL('../test-vectors/trace-db-service-mapping.json', import.meta.url), 'utf8'),
);
const systemKey = /^[a-z][a-z0-9._-]*$/;

function trimAscii(value) {
  return value.replace(/^[\t-\r ]+|[\t-\r ]+$/g, '');
}

function normalizeSystem(value) {
  const key = trimAscii(value).replace(/[A-Z]/g, (char) => char.toLowerCase());
  return Object.hasOwn(system_aliases, key) ? system_aliases[key] : key;
}

function parseMapping(config) {
  const aliases = new Map();
  const conflicts = new Set();
  for (const entry of (config ?? '').split(',')) {
    const parts = entry.split('=');
    if (parts.length !== 2) continue;
    const key = normalizeSystem(parts[0]);
    const alias = trimAscii(parts[1]);
    if (!systemKey.test(key) || alias === '' || /[\x00-\x1f\x7f]/.test(alias)) continue;
    if (aliases.has(key) && aliases.get(key) !== alias) conflicts.add(key);
    aliases.set(key, alias);
  }
  for (const key of conflicts) aliases.delete(key);
  return aliases;
}

function resolveAlias({ config, supported, span_kind, attributes }) {
  if (!supported || span_kind !== 'CLIENT') return null;
  const system = [attributes['db.system.name'], attributes['db.system']].find(
    (value) => typeof value === 'string' && trimAscii(value) !== '',
  );
  if (system === undefined) return null;
  return parseMapping(config).get(normalizeSystem(system)) ?? null;
}

for (const [legacy, canonical] of Object.entries(system_aliases)) {
  assert.match(legacy, systemKey);
  assert.match(canonical, systemKey);
  assert(!Object.hasOwn(system_aliases, canonical), 'system aliases must resolve in one step');
  assert.equal(parseMapping(legacy + '=db-alias').get(canonical), 'db-alias');
  assert.equal(parseMapping(canonical + '=db-alias').get(normalizeSystem(legacy)), 'db-alias');
}

for (const vector of cases) {
  assert.equal(resolveAlias(vector), vector.expected_alias, vector.name);
}
console.log('PASS: ' + cases.length + ' trace database component mapping vectors.');
