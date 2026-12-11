# Trace database dependency service-name mapping

This development contract defines how Beacon instrumentation supplies a logical name for a
database dependency on outgoing database CLIENT spans. Component repositories document the
instrumentations and versions that implement it.

## Configuration

| Environment variable | Value | Default |
| --- | --- | --- |
| `BEACON_TRACE_DB_SERVICE_MAPPING` | Comma-separated `<db-system>=<service-name>` entries | Unset |

```sh
export BEACON_TRACE_DB_SERVICE_MAPPING='postgresql=orders-db,redis=orders-cache'
```

Implementations MUST read the mapping at process startup. An unset or blank value defines an
empty map. Split the value on commas, then split each nonblank entry on its single `=`.
Trim ASCII whitespace from both sides. The normalized database system MUST match
`[a-z][a-z0-9._-]*`. The service name MUST be nonempty and contain no ASCII control
characters. Preserve the case and internal spaces of the service name.

Normalize system names by trimming ASCII whitespace, converting ASCII letters to lowercase,
and mapping `postgres` to `postgresql`. Use this normalization for both configured keys and
span attribute values. Matching is exact after normalization.

Skip blank entries. Ignore malformed entries and keep applying valid entries. Identical
mappings for one normalized key are equivalent to a single mapping. If valid entries assign
different service names to the same normalized key, ignore that key. Report malformed and
conflicting entries at startup without echoing their values. Application startup and telemetry
collection continue with the remaining rules.

## Span behavior

1. Apply the rule only to supported database instrumentation that produces spans with
   `SpanKind.CLIENT`.
2. Run existing peer resolution, including endpoint-specific mappings, before the database
   mapping. If the span has a nonblank name in `peer.service`, `service.peer.name`, or
   `server.service.name`, preserve that identity and skip the database mapping.
3. Read the first nonblank string from `db.system.name`, then `db.system`. Normalize that value
   and look it up once. If neither attribute supplies a system or the selected system has no
   matching entry, skip the mapping.
4. On a match, set the peer service name on the span using the attribute emitted by the active
   instrumentation convention: `peer.service`, `service.peer.name`, or `server.service.name`.
   If the existing convention emits both current and compatibility attributes, write the same
   value to both. Follow the [OpenTelemetry peer service attribute conventions][otel-peer].

Only the dependency name on the eligible span is assigned by this setting. Preserve application
Resource attributes such as `service.name` and `service.namespace`, peer namespace, span names,
trace context, database attributes, and network endpoint attributes. The setting's scope is
traces.

The mapping groups all matching database client spans by system. To distinguish individual
endpoints of the same system, use the instrumentation's endpoint-specific peer mapping where
available. The [OpenTelemetry Java agent][otel-java] provides one such mapping.

## Conformance

For `postgresql=orders-db,redis=orders-cache`, verify the following on exported spans.

| Input | Expected peer service name |
| --- | --- |
| Database CLIENT span with `db.system.name=postgresql` | `orders-db` |
| Database CLIENT span with only legacy `db.system=postgres` | `orders-db` |
| Database CLIENT span with `db.system.name=mysql` and `db.system=postgres` | No name assigned by this mapping |
| Redis CLIENT span with `db.system.name=redis` | `orders-cache` |
| PostgreSQL CLIENT span already named `billing-db` by an endpoint rule | `billing-db` |
| HTTP CLIENT span or a database span of another kind | No name assigned by this mapping |

Check that unset and blank configuration leave spans as produced by existing instrumentation.
Verify that ` PostgreSQL = orders-db , postgres=orders-db ` produces one rule, and that
`postgresql=orders-db,postgres=other-db,invalid,redis=orders-cache` applies only the Redis rule.
Verify the emitted peer name in each supported semantic-convention mode and check that the
application Resource and other span attributes are preserved.

[otel-peer]: https://opentelemetry.io/docs/specs/semconv/registry/attributes/service/#service-attributes-for-peer-services
[otel-java]: https://opentelemetry.io/docs/zero-code/java/agent/instrumentation/#peer-service-name
