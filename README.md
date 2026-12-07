# Beacon Specifications

This repository is the authoritative source for shared Beacon specifications and conformance resources. It defines contracts implemented across languages and components.

| Area | Specification |
| --- | --- |
| Profiling | [Service identity and receiver grouping](spec/profiling-service-identity.md) |
| Security | [Events, log binding, identity, configuration, runtime SBOM, schemas, and conformance vectors](SECURITY-SPEC.md) |
| Security wire protocol | [gRPC and HTTP/protobuf ingest, event model, and receiver contract](spec/security/wire-protocol.md) |

For installation, configuration, and troubleshooting, see the [Beacon documentation](https://beacon-observability.github.io/docs/). Implementation, validation, and release support are owned by the corresponding component repositories.

## Contributing

- Review contract changes with the affected producers and receivers. Record compatibility impacts and update the corresponding schemas, examples, or conformance vectors when applicable.
- Pin the specification revision by commit in component repositories and report the version actually implemented. See the [shared maintenance principles](docs/maintenance.md) and [new language onboarding guide](docs/language-onboarding.md).
- Run `node scripts/check.mjs` to validate the Security schemas, examples, and conformance vectors.

The Security history was imported from [beacon-security-spec](https://github.com/beacon-observability/beacon-security-spec) with its original commit IDs. Existing Security schema identifiers are part of the published contract.

Licensed under the [Apache License 2.0](LICENSE).
