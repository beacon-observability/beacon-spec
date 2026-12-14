# Trace database component alias mapping

This development contract defines how Beacon assigns an alias to a database component for
grouping and display. For example, PostgreSQL calls made by an application can be grouped
under `orders-db`.

## Configuration

| Environment variable | Value | Default |
| --- | --- | --- |
| `BEACON_SERVICE_MAPPING` | Comma-separated `<db-system>=<component-alias>` entries | Unset |

```sh
export BEACON_SERVICE_MAPPING='postgresql=orders-db,redis=orders-cache'
```

Implementations MUST read the mapping at process startup. In this contract, a string is blank
if it is empty after trimming ASCII whitespace: U+0009 through U+000D and U+0020. An unset or
blank value defines an empty map. Split the value on commas, then split each nonblank entry
on its single `=` and trim ASCII whitespace from both sides. The database system key MUST
match `[a-z][a-z0-9._-]*` after normalization. A component alias MUST be nonempty and contain
no ASCII control characters (U+0000 through U+001F and U+007F). Preserve its case and internal
spaces.

Normalize a database system by trimming ASCII whitespace, converting ASCII letters to lowercase,
and applying the `system_aliases` table in the [shared conformance vectors][vectors] once.
The table covers `postgres` and legacy OpenTelemetry values with direct replacements in the
[database migration guide][otel-db]. Other values are used as trimmed and lowercase, including
legacy values without a direct replacement. Apply this normalization to configured keys and
database system attribute values. Matching is exact after normalization.

Skip blank entries. Ignore malformed entries and keep applying valid entries. Identical
mappings for one normalized key are equivalent to a single mapping. If valid entries assign
different aliases to the same normalized key, ignore that key. Report malformed and
conflicting entries at startup without echoing their values. Application startup and telemetry
collection continue with the remaining rules.

## Span behavior

1. Apply the rule only to supported database instrumentation that produces spans with
   `SpanKind.CLIENT`.
2. Read the first nonblank string from `db.system.name`, then `db.system`. Skip missing,
   non-string, or blank values. Normalize the selected value and look it up once. A missing
   system or unmatched key yields no component alias.
3. On a match, the producer MUST set the string span attribute `db.system.alias` to the
   configured alias before export. Consumers can use this attribute for component grouping
   or display. Adopting components MUST document their supported instrumentations and versions.

Preserve the original `db.system.name` and `db.system` values, Resource identity, span name and
trace context, and network attributes. Endpoint resolution continues to supply peer identities
according to its own rules. For example, all matching PostgreSQL calls can have the alias
`orders-db`, including calls that resolve to a peer named `billing-db`.

## Conformance

Use the [shared conformance vectors][vectors] to check component alias resolution for stable,
legacy, and dual-emitted database attributes, configuration errors, and whitespace handling.
The `attributes` object holds the input span attributes. The `expected.attributes` object
lists the attributes set by the mapping. A match produces an entry such as
`"db.system.alias": "orders-db"`. An empty object expects the mapping to produce no attribute.
Verify the adoption binding with two database calls of the same type, one whose endpoint
matches a configured peer rule and one whose endpoint does not. Both calls MUST resolve
the same component alias. Check that their peer identities and database attributes match
what the instrumentation would export with the alias mapping disabled.

[otel-db]: https://opentelemetry.io/docs/specs/semconv/non-normative/db-migration/#database-system-name
[vectors]: ../test-vectors/trace-db-service-mapping.json
