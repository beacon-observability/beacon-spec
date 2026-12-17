# Trace database monitoring context propagation

This development contract defines how Beacon propagates application service identity, database target metadata, and W3C Trace Context onto outbound SQL statements (Database Monitoring, DBM). Consistent context propagation lets database monitoring collectors and observability backends attribute database load to calling services and correlate query executions with distributed traces. Each language repository tracks instrumentation support and release status independently.

## Scope and non-goals

### In scope (Phase 1 normative contract)

- Synchronous SQL client instrumentation for **PostgreSQL (`postgresql`)**, **MySQL (`mysql`)**, and **MariaDB (`mariadb`)** only (resolved using `system_aliases` in [the alias mapping vectors][alias-vectors]).
- Outbound SQL comment propagation only, with zero extra database round trips.
- Two configuration settings only: `BEACON_DBM_PROPAGATION_MODE` and `BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT`.
- Eight allowlisted comment keys only (OpenTelemetry semantic convention attribute names plus W3C `traceparent`): `db.namespace`, `db.system.alias`, `db.system.name`, `deployment.environment.name`, `server.address`, `service.name`, `service.version`, and `traceparent`.
- Direct statement execution supports both `service` and `full` (`traceparent`) modes; prepared statements (`prepare*`) support static `service`-level comments at prepare time only and MUST NOT include `traceparent`.

### Non-goals (out of scope for Phase 1)

- Out-of-band session or client-info channels (such as Oracle `V$SESSION.ACTION`, SQL Server `CONTEXT_INFO`, or PostgreSQL `ApplicationName` for prepared statements). These are deferred to planned Phase 2 work and are NOT normative Phase 1 requirements.
- Oracle, Microsoft SQL Server, document databases (such as MongoDB), reactive SQL drivers (such as R2DBC), and other database dialects.
- Additional metadata keys such as `route`, `db_driver`, `peer.service`, dynamic service hashes, arbitrary Resource or user tags, and bind parameters.
- Full SQL lexer or AST parsing on the query hot path; implementations use lightweight boundary and prefix checks.
- Non-prepared batch statements (`Statement.addBatch(String)` / `executeBatch()`); prepared-statement batches automatically inherit the prepare-time static comment.
- Downstream database monitoring collector scraping, SQL normalization/fingerprinting, and backend ingestion or UI contracts.

## Correlation model and producer boundaries

Beacon DBM context propagation serves two distinct correlation goals:

1. **Service-level attribution**: Identify which calling service and database target produced database load using low-cardinality metadata (`service.name`, `deployment.environment.name`, `service.version`, `db.system.name`, `db.system.alias`, `server.address`, `db.namespace`). This supports workload attribution when tracing is disabled or unsampled and across pooled prepared statements.
2. **Execution-level trace correlation**: Link a specific direct SQL execution to its OpenTelemetry `SpanKind.CLIENT` database span via W3C `traceparent`.

### Producer boundaries

- Producers MUST capture or sanitize the original unannotated SQL for span attributes (`db.query.text`, `db.statement`, `db.query.summary`) before or independently of DBM comment injection so span telemetry never contains injected DBM comments.
- Producers MUST preserve all OpenTelemetry database semantic convention attributes (`db.system.name`, `db.system`, `db.operation.name`, `db.collection.name`, `db.namespace`, `server.address`, `server.port`), OpenTelemetry Resource identity (`service.name`, `deployment.environment.name`, `service.version`), span hierarchy and trace context, and `db.system.alias` as defined in [Database component alias mapping](./trace-db-service-mapping.md).
- Producers and downstream consumers MUST distinguish execution-level correlation (`traceparent` present) from service-level attribution (`traceparent` absent) and MUST NOT claim exact single-execution trace attribution when `traceparent` is omitted.
- Setting `BEACON_DBM_PROPAGATION_MODE=disabled` (or leaving it unset) and restarting restores completely unmodified SQL output with zero query-path comment overhead.

## Phased rollout plan

- **Phase 1 (Normative — Safe SQL Comment Propagation)**: Synchronous SQL clients for PostgreSQL, MySQL, and MariaDB using the two configuration settings, eight allowlisted keys, prepend-by-default placement with lightweight safety fallbacks, prepared-statement `service`-only downgrade, and verification against the [shared conformance vectors][vectors] plus live PostgreSQL/MySQL smoke tests.
- **Phase 2 (Planned — Out-of-Band Session Channels & Extended Engines)**: Out-of-band session/client-info channels for Oracle, Microsoft SQL Server, and optional opt-in prepared-statement trace attribution behind explicit opt-in flags documenting round-trip latency, connection-pool cleanup, and proxy connection-pinning trade-offs.

## Configuration

| Environment variable | Value | Default | Meaning |
| --- | --- | --- | --- |
| `BEACON_DBM_PROPAGATION_MODE` | `disabled` \| `service` \| `full` | `disabled` | Master switch enabling or disabling SQL comment injection: `disabled` turns SQL comment injection off completely; `service` enables SQL comment injection with static service and database target metadata; `full` enables service/database metadata plus W3C `traceparent` on eligible direct statement executions (prepared statements still receive static `service`-level comments only). |
| `BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT` | `false` \| `true` | `false` | Controls comment placement **only when `BEACON_DBM_PROPAGATION_MODE` is `service` or `full`** (ignored when `disabled`, where no comments are injected). When enabled and `false` (default), prepends comments so long-SQL tail truncation preserves metadata; when enabled and `true`, always appends comments at the end. |

```sh
# Enable service-level SQL comment injection (default: disabled)
export BEACON_DBM_PROPAGATION_MODE='service'

# Or enable execution-level traceparent + service SQL comments, always appended
export BEACON_DBM_PROPAGATION_MODE='full'
export BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT='true'
```

### Parsing and precedence rules

- Implementations MUST read configuration at process startup and cache static process-level Resource fields (`service.name`, `deployment.environment.name`, `service.version`).
- Trim leading and trailing ASCII whitespace (`U+0009` through `U+000D` and `U+0020`) and parse values case-insensitively.
- On an invalid value, implementations MUST log a single startup warning without echoing raw sensitive values and fall back to that setting's default (`disabled` for `BEACON_DBM_PROPAGATION_MODE`; `false` for `BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT`). Application startup and telemetry collection MUST continue normally.
- **Runtime properties and precedence**: Implementations MAY expose runtime-idiomatic equivalents (for example, `-Dbeacon.dbm.propagation.mode` and `-Dbeacon.dbm.always-append-sql-comment`). Explicit runtime properties take precedence over environment variables (`runtime property > environment variable > default`).
- **Interoperability with upstream SQLCommenter flags**: Explicit Beacon DBM configuration takes precedence over upstream experimental OpenTelemetry SQLCommenter flags, and producers MUST NOT emit duplicate comments alongside an upstream SQLCommenter implementation.

## SQL comment wire format

### Syntax and encoding

A Beacon DBM SQL comment uses SQLCommenter-compatible block comment syntax:

```sql
/*k1='v1',k2='v2'*/
```

- Keys MUST be sorted in ascending ASCII lexicographical order (`db.namespace`, `db.system.alias`, `db.system.name`, `deployment.environment.name`, `server.address`, `service.name`, `service.version`, `traceparent`).
- Key-value pairs MUST be separated by `,` with no spaces around `,` or `=`.
- Values MUST be enclosed in single quotes (`'...'`). Empty, blank, or absent values MUST be omitted; if no eligible keys have non-empty values, emit no comment and leave SQL unmodified.
- `.` is an RFC 3986 unreserved character (`ALPHA / DIGIT / "-" / "." / "_" / "~"`) and is preserved unencoded in SQLCommenter keys (for example, `service.name='orders'`).
- Values MUST be UTF-8 encoded and RFC 3986 percent-encoded (leaving `A-Z`, `a-z`, `0-9`, `-`, `.`, `_`, `~` unencoded; encoding all other bytes as uppercase `%XX`, so spaces become `%20`, single quotes become `%27`, `/` becomes `%2F`, and `*` becomes `%2A`). Encoded values MUST NEVER contain literal `'`, `/*`, or `*/`.

### Allowlisted keys

| Key | Source attribute | Mode eligibility | Statement eligibility |
| --- | --- | --- | --- |
| `db.namespace` | Target database name (`db.namespace`, fallback `db.name`) | `service`, `full` | Direct and prepared |
| `db.system.alias` | Configured database component alias (`db.system.alias` per [component alias mapping](./trace-db-service-mapping.md), omitted when unset) | `service`, `full` | Direct and prepared |
| `db.system.name` | Normalized target database system (`db.system.name`, fallback `db.system`, normalized via `system_aliases` in [the alias mapping vectors][alias-vectors]) | `service`, `full` | Direct and prepared |
| `deployment.environment.name` | Resource `deployment.environment.name` (fallback `deployment.environment`) | `service`, `full` | Direct and prepared |
| `server.address` | Target host (`server.address`) | `service`, `full` | Direct and prepared |
| `service.name` | Resource `service.name` | `service`, `full` | Direct and prepared |
| `service.version` | Resource `service.version` | `service`, `full` | Direct and prepared |
| `traceparent` | Active `SpanKind.CLIENT` `SpanContext` (`00-<32-hex-trace_id>-<16-hex-span_id>-<2-hex-flags>`) | `full` | Direct only (NEVER at `prepare*`) |

### Normative examples

Assume `service.name="orders"`, `deployment.environment.name="prod"`, `service.version="1.0.0"`, `db.system.name="postgresql"`, `db.system.alias="orders-db"`, `server.address="db.internal"`, `db.namespace="orders"`, and `traceparent="00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"`:

- **`disabled` mode** (`SELECT 1;`):
  ```sql
  SELECT 1;
  ```
- **`service` mode** (direct or prepared statement, default prepend):
  ```sql
  /*db.namespace='orders',db.system.alias='orders-db',db.system.name='postgresql',deployment.environment.name='prod',server.address='db.internal',service.name='orders',service.version='1.0.0'*/ SELECT 1;
  ```
- **`full` mode, direct statement** (default prepend):
  ```sql
  /*db.namespace='orders',db.system.alias='orders-db',db.system.name='postgresql',deployment.environment.name='prod',server.address='db.internal',service.name='orders',service.version='1.0.0',traceparent='00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'*/ SELECT 1;
  ```
- **`full` mode, prepared statement** (downgrades to static `service`-level comment; omits `traceparent`):
  ```sql
  /*db.namespace='orders',db.system.alias='orders-db',db.system.name='postgresql',deployment.environment.name='prod',server.address='db.internal',service.name='orders',service.version='1.0.0'*/ SELECT * FROM orders WHERE id = ?
  ```

## Placement, safety guards, and span lifecycle

### Comment placement

When SQL comment propagation is enabled (`BEACON_DBM_PROPAGATION_MODE` is `service` or `full`) and `BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT=false` (the default), producers **prepend** the comment (`/*...*/ <sql>`, preserving any leading ASCII whitespace before `<comment>`). When `BEACON_DBM_PROPAGATION_MODE=disabled`, no comments are injected regardless of `BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT`.

Producers MUST switch to **append** placement when any of the following holds:

1. `BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT=true`.
2. The SQL (ignoring leading ASCII whitespace) starts with `CALL` (case-insensitive, followed by ASCII whitespace or `(`).
3. The target database is `mysql` or `mariadb` and the SQL (ignoring leading ASCII whitespace) starts with `{` (driver escape calls such as `{call ...}`).
4. The target database is `postgresql` and the SQL contains an optimizer hint block `/*+`.

When **appending**:

- If the SQL (ignoring trailing ASCII whitespace) ends with an un-commented semicolon (`;`), insert the comment immediately before that trailing `;` while preserving `;` and any trailing ASCII whitespace after `;`.
- Otherwise, append the comment at the very end of the SQL after any trailing whitespace or terminating newline so that any line-comment terminator (`\n`) remains before the injected comment.
- Separate the appended comment from the immediately preceding character with a single ASCII space (`U+0020`) unless that preceding character is already ASCII whitespace.

### Lightweight skip and idempotency guards

Producers MUST leave the SQL unmodified when any of the following holds:

- `BEACON_DBM_PROPAGATION_MODE=disabled`, or the operation is not executed through a supported synchronous SQL client instrumentation (if a span is attached to the operation, it MUST be `SpanKind.CLIENT`; static `service`-level metadata MUST still be injected when no active database span exists, such as during `prepare*` or when tracing is disabled).
- The normalized target database system is not one of `postgresql`, `mysql`, or `mariadb`.
- The SQL is null, empty, blank (ASCII whitespace only), or contains only `;` and ASCII whitespace.
- The target database is `postgresql` and the SQL (ignoring leading ASCII whitespace) starts with `{` (driver escape syntax such as `{call ...}`).
- Appending to a statement whose final line contains an active single-line comment (`--`, or `#` for `mysql` and `mariadb`) without a following newline before the end of the SQL.
- A Beacon DBM comment is already present at the injection boundary: check for a `/*...*/` block containing any allowlisted `<key>='` marker (`db.namespace='`, `db.system.alias='`, `db.system.name='`, `deployment.environment.name='`, `server.address='`, `service.name='`, `service.version='`, or `traceparent='`) at the start (after leading ASCII whitespace) or at the end (before optional trailing `;` and trailing ASCII whitespace). This prevents duplicate injection without requiring a full SQL lexer.

### Prepared statements, span lifecycle, and privacy

- **Prepared statements**: Prepared statements (`prepare*`) MUST NOT receive `traceparent` at prepare time. In `full` mode, prepared statements MUST downgrade to static `service`-level comments (omitting `traceparent`).
- **Span timing and sampling**: On direct statement execution paths in `full` mode, producers MUST start the database `SpanKind.CLIENT` span *before* formatting the SQL comment so `traceparent` carries the database client span's own `trace_id` and `span_id` (including root database spans with no parent). Whenever the span context is valid, emit `traceparent` with the span's actual W3C trace flags (`01` when sampled, `00` when unsampled); omit `traceparent` only when no valid span context exists. Implementations MUST resolve the sampling decision before sending the query; consumers should note that `00` indicates an unsampled span that may not be retained by downstream trace backends.
- **Privacy and bind parameters**: Bind parameters (`db.query.parameter.*`), raw SQL literals, PII, and credentials MUST NEVER enter SQL comments. Bind-parameter capture settings remain independent and disabled by default.
- **Operator notice**: SQL comments become part of the transmitted SQL text and are visible in database server logs, slow query logs, active session/process views, and statement digest tables.

## Conformance

Use the [shared conformance vectors][vectors] to verify configuration parsing, 8-key formatting and encoding, placement rules, safety skip guards, idempotency, prepared-statement downgrade, and sampled/unsampled `traceparent` emission.

Adopting language repositories MUST satisfy these verification gates before claiming Phase 1 support:

1. **Configuration and formatting**: Pass all `config_cases` and `format_cases`, including runtime property precedence, invalid value warn-once fallback, `db.system.alias` omission when unset and emission when configured, and RFC 3986 percent-encoding.
2. **SQL placement and edge cases**: Pass all `sql_cases`, including default prepend, `always_append` with and without trailing `;`, `CALL` and PostgreSQL `/*+` append fallback, MySQL vs. PostgreSQL `{call ...}` handling, trailing `--` and MySQL `#` skip, newline-terminated `--`/`#` append, and boundary duplicate-injection guard.
3. **Span SQL isolation and timing**: Verify `db.query.text` / `db.statement` excludes the injected DBM comment and `traceparent` carries the database `SpanKind.CLIENT` span's IDs.
4. **Pooled prepared-statement reuse**: Execute a pooled prepared statement across two distinct request traces in `full` mode and verify zero `traceparent` leakage across requests.
5. **Real-database smoke verification**: Execute representative statements against live PostgreSQL and MySQL servers, confirming successful query execution and observable comments in database-side query views or logs.

[alias-vectors]: ../test-vectors/trace-db-service-mapping.json
[vectors]: ../test-vectors/trace-dbm-context-propagation.json
