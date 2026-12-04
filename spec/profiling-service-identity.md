# Profiling service identity

This development contract defines how Beacon Profiling producers and receivers represent service name, deployment environment, and application version. Consistent labels let consumers group profiles by the same service identity used for other signals. Each implementation tracks release support independently.

## Upload identity

Producers carry service identity in the OpenTelemetry Resource keys `service.name`, `deployment.environment.name`, and `service.version`. Omit each identity key whose value is absent or empty.

On transports with a Resource model, carry the identity in Resource attributes. For HTTP multipart uploads to `/profiling/v1/input`, Java JFR and pprof producers carry the same keys as `key:value` entries in `event.json`'s comma-separated `tags_profiler` string. For example, `service.name:orders,deployment.environment.name:prod,service.version:1.0.0` carries all three values.

## Receiver grouping labels

Receivers derive exactly one grouping label from each nonempty identity key. Omit the grouping label when its source value is absent or empty.

| Upload key | Grouping label |
| --- | --- |
| `service.name` | `service` |
| `deployment.environment.name` | `env` |
| `service.version` | `service_version` |

In multipart `event.json`, a top-level `version` field belongs to the upload protocol. The application version is supplied by the `service.version` upload tag and grouped by `service_version`.

When forwarding a multipart profile with grouping labels, write the labels in `event.json.tags_profiler` alongside the original Resource keys. Preserve the attachments and protocol metadata.

## Conformance

Verify that Java JFR and pprof uploads carrying the same Resource identity produce the same grouping labels. Check that missing and empty values are omitted, that an upload protocol version leaves the application version unset when `service.version` is absent, and that forwarding preserves the attachments and original Resource keys.
