# Security wire protocol v1 conformance vectors

This directory defines the shared conformance vectors for the
[Security wire protocol](../../spec/security/wire-protocol.md). The wire profile
identifier is `beacon-security-proto-v1`.

Each vector provides:

- `request.bin`: the serialized protobuf request;
- `request.json`: the canonical proto3 JSON representation for review and
  debugging;
- `response.json`: the expected application-level result;
- optional `receiver.txt`: receiver-side assertions such as idempotency and SBOM
  assembly.

Binary vectors are generated from the pinned protobuf package and are committed
with the specification so every language tests the same bytes. JSON files are
not an alternative wire format; they document the decoded content.

## Required finding vectors

| Name | Purpose |
| --- | --- |
| `finding-minimal` | Required fields only. |
| `finding-full` | Complete evidence, request, component, and trace context. |
| `finding-sampled-out` | `evidence_sampled=false` with omitted evidence. |
| `finding-truncated` | Declared collection or encoding truncation. |
| `finding-unicode` | Non-ASCII names and escaped values in structural fields. |
| `finding-multiple` | Multiple findings in one request. |
| `finding-no-evidence` | A `no_evidence` finding when export is enabled. |
| `finding-invalid-id` | Negative case: missing or empty `event_id`. |
| `finding-invalid-time` | Negative case: non-positive `time_unix_nano`. |

## Required SBOM vectors

| Name | Purpose |
| --- | --- |
| `sbom-single` | Single-part inventory. |
| `sbom-empty` | Complete empty inventory that clears the previous list. |
| `sbom-multipart-0`, `sbom-multipart-1` | Parts of one collection with a shared `collection_id` and `snapshot_hash`. |
| `sbom-missing-part` | Incomplete collection must not replace the previous inventory. |
| `sbom-duplicate-part` | Duplicate part must be idempotent. |
| `sbom-older-collection` | A late older collection must not overwrite a newer complete collection. |

## Required transport scenarios

| Scenario | Expected behavior |
| --- | --- |
| HTTP finding batch | `POST /v1/security/findings` with `application/x-protobuf`. |
| gRPC finding batch | `SecurityExportService/ExportFindings`. |
| HTTP SBOM part | `POST /v1/security/sbom/snapshots`. |
| gRPC SBOM part | `SecurityExportService/PublishSbom`. |
| Partial success | Retry only `retryable=true` events and retain `event_id`. |
| Rate limit | Honor `Retry-After` and `retry_after_ms`. |
| Oversized batch | Split and retry after `413` or `RESOURCE_EXHAUSTED`. |
| Shutdown | Flush until the configured deadline, then count dropped events. |

## Conformance levels

Implementations report each level separately:

1. `model`: emits the documented logical fields with the correct meaning.
2. `codec`: encodes and decodes the binary vectors exactly.
3. `http`: sends conformant HTTP/protobuf requests.
4. `grpc`: sends conformant gRPC requests.
5. `retry`: implements partial success, retry, and idempotency.
6. `sbom`: implements multipart assembly and snapshot replacement rules.
7. `receiver`: accepts the shared requests and satisfies the
   [receiver contract](../../spec/security/receiver-contract.md).

An implementation MUST NOT claim a level it has not validated.
