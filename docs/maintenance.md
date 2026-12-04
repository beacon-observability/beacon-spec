# Maintenance Principles

## Repository Responsibilities

| Content | Maintained in |
| --- | --- |
| Shared contract for Profiling service identity | [Profiling service identity](../spec/profiling-service-identity.md) |
| Product overview, user guides, and language entry points | [Beacon documentation](https://beacon-observability.github.io/docs/) |
| Shared maintenance principles and cross-component specifications | [beacon-spec](../README.md) |
| Language source, enhancements, configuration, tests, upstream baseline, builds, and releases | The corresponding language repository |
| Shared contract for Beacon Security events, identity, configuration, fingerprints, and runtime SBOM data | [Security specification](../SECURITY-SPEC.md) |
| Language-specific Beacon Security implementation, coverage, tests, configuration bindings, and release evidence | The corresponding language repository |
| Ingestion, processing, and platform presentation | DataKit and the corresponding platform projects |

Component repositories own source commits, dependency versions, checksums, and release evidence. The documentation site links to versioned component records. Changes to cross-component interfaces are reviewed by the affected repositories.

Language implementations pin an immutable revision of the shared Beacon Security specification.
The specification does not imply that every language implements the capability or that any
implementation has completed release acceptance.

## Upstream Maintenance

- Select a maintenance model that fits each language. Languages are not required to copy the Java project structure.
- Java uses a complete-source downstream model, preserving the upstream layout and history while allowing native instrumentation enhancements. See the [Java repository](https://github.com/beacon-observability/beacon-java) for synchronization, baseline, and release documentation.
- Node.js uses a standalone downstream copy of the complete OpenTelemetry JavaScript Contrib source and history, with Beacon-specific additions kept isolated. See the [Node.js repository](https://github.com/beacon-observability/beacon-nodejs) for its baseline, synchronization, and release-preparation documentation.
- Python uses a standalone downstream copy of the complete OpenTelemetry Python Contrib source, preserving existing Beacon-specific commits and upstream history. See the [Python repository](https://github.com/beacon-observability/beacon-python) for synchronization, baseline, and release-preparation documentation.
- Rust uses an independent fastrace source snapshot with a pinned upstream baseline. Reviewed upstream differences are applied with a three-way merge; the repository does not use a GitHub fork relationship. See the [Fastrace repository](https://github.com/beacon-observability/fastrace) for scope, source provenance, and acceptance evidence.
- Pin upstream versions and commits, keep Beacon-specific differences controlled, and maintain corresponding regression tests.
- Track official upstream updates. Evaluate changes, resolve conflicts, and validate before adoption; "always current" never means releasing an untested upstream update directly.
- Contribute generally useful fixes upstream whenever practical. Remove duplicate downstream implementations after an equivalent upstream solution has been validated.

Synchronization frequency and response targets depend on actual maintenance capacity. Complete and validate one synchronization cycle before automating it. No dedicated bot or fixed number of workflows is assumed.

## Independent Releases

Each language defines its own versions and release cadence. Java, C++, Go, Node.js, Python, PHP, Rust, .NET, and Ruby are not required to release together, and a language release does not require a new unified Beacon version.

Each language repository is responsible for:

1. Pinning release source and dependency provenance while retaining licenses and required third-party notices.
2. Validating the capabilities, runtime environments, and ingestion compatibility claimed for the release, including regression tests for Beacon-specific enhancements.
3. Publishing release notes, artifact verification data, known limitations, and rollback instructions.
4. Keeping published tags and artifacts immutable and issuing a new version for fixes.

At the initial official release, add the installation and release entry points to [Beacon Docs](https://github.com/beacon-observability/docs). Keep the user guides aligned with the version and support scope they document. Component release records are authoritative for exact versions.

## Documentation Links

- Within this repository: use links relative to the current Markdown file. The target must be committed to this repository. Use [README](../README.md) to return to the project home page.
- Across repositories: use a complete HTTPS URL containing the organization and repository. File links must specify a branch, tag, or commit and must not depend on the local workspace layout.
- Development documentation: a development branch may be linked when the content is explicitly described as mutable. Official installation, compatibility, and validation documentation must link to the corresponding release tag or pinned commit.
- Before release: collect confirmed target locations in the relevant documentation guide and mark them as pending. Do not invent unknown URLs or provide placeholder download links.
- Before publishing: confirm that each target file has been committed and that the cross-repository URL is accessible to its intended readers. A valid URL shape, a same-named local file, or administrator access does not replace this check.
- When files or branches move, update their entry points and references together. Documentation must not depend on maintainers' absolute paths, sibling clones, or operating systems.

## Documentation and Support Commitments

- Describe supported, experimental, and planned capabilities separately.
- Use consistent, user-facing concepts across languages without forcing different runtimes to share implementation or configuration details.
- Publish performance overhead, synchronization targets, and support periods only after testing or maintainer confirmation; estimates are not guarantees.
- Add CI only for concrete synchronization, validation, and release needs. Workflow structure depends on execution cost and permission boundaries.
- Consider a combined version, unified installer, or generated product manifest only if a real unified-suite delivery need emerges.
