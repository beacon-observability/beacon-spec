import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = new URL('../test-vectors/sbom-publication-v2.json', import.meta.url);
const { entries, vectors } = JSON.parse(readFileSync(source, 'utf8'));

function publicationDecisions(vector) {
  let accepted;
  let retryCurrentSnapshot = false;
  const configuredInterval = vector.resend_seconds;
  const resendSeconds =
    Number.isInteger(configuredInterval) && configuredInterval > 0 ? configuredInterval : 1800;
  return vector.collections.map(({ elapsed_seconds, dependencies, admission }) => {
    if (dependencies === null) {
      return false;
    }

    const normalized = dependencies.map(key => {
      const { name, version, hash } = entries[key];
      return JSON.stringify([name, version, hash]);
    }).sort();
    const content = JSON.stringify(normalized);
    if (accepted && !retryCurrentSnapshot && content === accepted.content &&
        elapsed_seconds - accepted.elapsedSeconds < resendSeconds) {
      return false;
    }

    retryCurrentSnapshot = admission === 'partial' || admission === 'failed';
    if (!retryCurrentSnapshot) {
      accepted = { content, elapsedSeconds: elapsed_seconds };
    }
    return true;
  });
}

for (const vector of vectors) {
  assert.deepEqual(
    publicationDecisions(vector),
    vector.collections.map(({ publish }) => publish),
    vector.name,
  );
}

console.log(`PASS: ${vectors.length} v2 SBOM publication vectors.`);
