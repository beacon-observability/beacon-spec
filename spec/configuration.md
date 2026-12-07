# Configuration Contract

These settings are the shared public surface. Language repositories document their property,
environment-variable, configuration-file, or SDK binding.

| Canonical key | Environment binding | Type | Default | Meaning |
| --- | --- | --- | --- | --- |
| `beacon.security.enabled` | `BEACON_SECURITY_ENABLED` | boolean | `false` | Enable the Security runtime lifecycle. |
| `beacon.security.sbom.enabled` | `BEACON_SECURITY_SBOM_ENABLED` | boolean | `true` | Enable runtime SBOM while Security is enabled. |
| `beacon.security.local-output.enabled` | `BEACON_SECURITY_LOCAL_OUTPUT_ENABLED` | boolean | `false` | Enable process-local diagnostic files. |
| `beacon.security.export.no-evidence.enabled` | `BEACON_SECURITY_EXPORT_NO_EVIDENCE_ENABLED` | boolean | `false` | Export findings classified as `no_evidence`; `unknown` and `suspected` remain eligible regardless of this setting. |
| `beacon.security.output` | `BEACON_SECURITY_OUTPUT` | path | implementation-defined | Diagnostic snapshot directory. |
| `beacon.security.evidence.file` | `BEACON_SECURITY_EVIDENCE_FILE` | path | unset | Optional diagnostic JSONL evidence file. |

Rules:

- Security and local output are opt-in.
- Enabling Security must not silently enable local disk output.
- Runtime SBOM is part of the enabled Security lifecycle unless explicitly disabled.
- Local files are diagnostic snapshots, not durable multi-process aggregation or confirmed backend
  delivery.
- Implementations may add bounded tuning settings in their own repository. Such settings are not
  cross-language contract merely because they use the `beacon.security.*` prefix.

The legacy log-based producer binding reuses OpenTelemetry transport, authentication, sampling, and
Collector configuration such as `OTEL_EXPORTER_OTLP_*` and `OTEL_LOGS_EXPORTER`. In that binding,
Beacon Security does not create duplicate transport or service-name settings.

The [Security wire protocol](security/wire-protocol.md) does not use the OTLP Logs transport. Its
canonical producer settings use `beacon.security.exporter.*`,
`beacon.security.findings.exporter.*`, and `beacon.security.sbom.exporter.*` as defined in that
document. Service identity still reuses `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES`, and the
SDK resource; the new protocol MUST NOT introduce a second service-name setting.

The former `security.*` properties and `SECURITY_*` environment variables are not aliases in this
contract. Implementations not publicly released before this baseline should fail closed or ignore
unknown legacy keys according to their normal configuration behavior.

## Dependency inventory scheduling

| Setting | Type | Default | Meaning |
| --- | --- | --- | --- |
| Collection delay | Positive integer seconds | `300` | Delay after a completed collection before starting the next one. |
| Unchanged snapshot resend interval | Positive integer seconds | `1800` | Minimum elapsed time before resending the same inventory on a successful collection. |

An invalid or zero interval falls back to its default. Existing collection-delay bindings,
including `beacon.security.sbom.refresh.seconds` / `BEACON_SECURITY_SBOM_REFRESH_SECONDS` where
supported, remain valid. Language repositories document the resend binding for their runtime.
Java documents its setting under `otel.instrumentation.beacon-security.sbom` using the
OpenTelemetry Java agent configuration API.

Setting the resend interval equal to the collection delay preserves publication on every
successful collection. Producers pinned to a previous specification may still follow that
cadence by default. Receivers must accept both cadences during rollout and should review
freshness thresholds before adopting the new default.

## Local CycloneDX output mode

Local output remains opt-in through the existing local-output setting. Producers that expose
the [local output modes](runtime-sbom.md#local-cyclonedx) default to `full`. Language repositories
document how to select `package` for smaller files. This setting applies only to local
`application.cdx.json` output.
