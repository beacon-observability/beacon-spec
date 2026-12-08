# Beacon Security Specification

Part of the [Beacon specifications](README.md).

This repository is the authoritative, language-neutral contract for Beacon Security telemetry.
It defines names, event shapes, identity, finding fingerprints, configuration semantics, runtime
SBOM exchange, examples, and conformance vectors. Runtime implementations stay in their language
repositories and pin an exact commit from this repository.

## Status

The contract is under development and has no stable release yet. Event schemas 1 and 2 share
fingerprint version 1 and the Beacon namespace. V2 is a breaking wire-format update; v1 schemas,
examples, and vectors remain available unchanged. Neither version provides aliases for former
SecurityContext packages, `security.*` configuration, or the `security_context` event source.

The current log-based producer contract exports a compact, single-line v2 JSON Body, moving event
time to native `time_unix_nano` and the occurrence ID to LogRecord
`attributes.event_id`. The Body omits `observed_at` and `occurrence_id`; all other
fields and nesting remain unchanged. `source` retains its existing Body and
attribute placement. There is no SIEM envelope or `message` wrapper. See the
[Security log binding](spec/log-record-binding.md) and its dedicated
[Body schema](schemas/beacon-security-log-body-v1.schema.json). `span_id` retains
its invocation correlation semantics. Runtime support, pinned contract revisions, and release acceptance remain
owned by each language repository. Published release evidence is not certification that every
implementation passes every conformance vector, or that a backend accepts its data.

The repository also defines a next-generation [Security wire protocol](spec/security/wire-protocol.md)
for new producers and receivers. It uses typed protobuf messages and independent gRPC and
HTTP/protobuf bindings. It intentionally does not reuse the OTLP Logs binding and does not
guarantee wire compatibility with it. The protobuf package is the source of truth for the new
protocol; the historical JSON schemas and log binding remain available for existing records and
implementations.

| Implementation | Released runtime evidence |
| --- | --- |
| Java | [Beacon Java 1.3.4](https://github.com/beacon-observability/beacon-java/releases/tag/v1.3.4): schema v2, fingerprint v1, default `no_evidence` filtering with an opt-in export switch. |
| Node.js | [Beacon Node.js 2.0.1](https://github.com/beacon-observability/beacon-nodejs/releases/tag/v2.0.1): schema v2, fingerprint v1, and the same export-policy setting. |
| Python | [Beacon Python 1.2.4](https://github.com/beacon-observability/beacon-python/releases/tag/v1.2.4): schema v2, fingerprint v1, and the same export-policy setting. |
| Other languages | Validate their released implementation and pinned contract before claiming conformance. |

## Contract layout

- [Security wire protocol](spec/security/wire-protocol.md) — gRPC and HTTP/protobuf ingest,
  message families, configuration, and conformance.
- [Security event model](spec/security/event-model.md) — finding and runtime SBOM semantics for
  the new protocol.
- [Security receiver contract](spec/security/receiver-contract.md) — validation, idempotency,
  partial success, and SBOM assembly.
- [Cross-language wire conformance](spec/security/conformance.md) — migration steps,
  installed-artifact, runtime/transport, receiver, and backend evidence requirements.
- [Canonical SBOM snapshot hash](spec/security/snapshot-hash.md) — exact shared byte
  algorithm and Unicode/optional-presence vectors.
- [Protobuf definitions](proto/beacon/security/v1) — source of truth for the new wire contract.
- [Security log binding](spec/log-record-binding.md) — existing producer export contract.
- [Security SIEM profile v1](spec/siem-fields-v1.md) — downstream field mapping reference
  with fifteen base fields plus process/trace correlation. Includes a [JSON Schema](schemas/beacon-security-siem-v1.schema.json),
  [examples](examples/siem/), and [reference vectors](test-vectors/siem-v1.json).
- [V2 event contract and migration](spec/events-v2.md)
- [V2 JSON Schema](schemas/beacon-security-event-v2.schema.json)
- [V1 event contract](spec/events.md)
- [Identity and fingerprint](spec/identity-and-fingerprint.md)
- [Configuration](spec/configuration.md)
- [Local CycloneDX and historical v1 runtime SBOM](spec/runtime-sbom.md)
- [V1 JSON Schema](schemas/beacon-security-event-v1.schema.json)
- [Examples](examples/)
- [Conformance vectors](test-vectors/)

Validate the repository with Node.js, without installing dependencies:

```bash
node scripts/check.mjs
```

This validates the historical contracts plus wire-model semantics and canonical
hash/state scenarios. The committed protobuf binaries additionally require the
[offline vector check](test-vectors/security-wire-v1/README.md#executable-shared-checks)
with the pinned development compiler; CI runs both checks and their negative
failure-detection tests.

## Adoption rules

An implementation must:

1. pin an immutable commit from this repository;
2. expose its implemented wire profile, schema, and fingerprint versions in build or artifact
   provenance;
3. pass the conformance vectors it claims;
4. document language-specific coverage, configuration bindings, performance evidence, and known
   gaps in its own repository;
5. avoid claiming support for optional fields or event families it does not emit.

The specification owns shared semantics. It does not own language instrumentation code, builds,
release cadence, Collector deployment, backend processing, or vulnerability confirmation.

## Provenance

The initial contract was derived from the locally validated Java migration of
[GuanceCloud/SecurityContext](https://github.com/GuanceCloud/SecurityContext). The new contract is
intentionally reset before public use: product names, configuration keys, sources, event names,
schema version, and fingerprint version are Beacon-native and have no legacy alias requirement.

## License

Apache License 2.0. See [LICENSE](LICENSE).
