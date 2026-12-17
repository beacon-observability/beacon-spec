# Trace database monitoring context propagation

This development contract defines how Beacon propagates application service identity and distributed trace context onto outbound database operations (Database Monitoring, DBM). Consistent context propagation lets database monitoring collectors and observability backends attribute database load to calling services and correlate database query executions with distributed traces. Each language repository tracks instrumentation support and release status independently.

## Purpose, scope, and correlation model

Beacon DBM context propagation serves two distinct correlation goals:

1. **Service-level attribution**: Identify which calling service, deployment environment, application version, and database driver produced database workload using low-cardinality static metadata. This supports workload aggregation and query attribution even when distributed tracing is unsampled or when prepared statements are pooled across requests.
2. **Execution-level trace correlation**: Link a specific database query execution to its corresponding OpenTelemetry `SpanKind.CLIENT` database span via W3C `traceparent`.

### Producer boundaries

- Beacon producers MUST propagate DBM context on the outbound database operation path (such as SQL comments in Phase 1) without altering the SQL recorded on trace telemetry.
- Producers MUST capture or sanitize the original unannotated SQL for span attributes (`db.query.text`, `db.statement`, `db.query.summary`) before or independently of DBM comment injection so span attributes never include injected Beacon DBM comments.
- Producers MUST preserve all OpenTelemetry database semantic convention attributes (`db.system.name`, `db.system`, `db.operation.name`, `db.collection.name`, `db.namespace`, `server.address`, `server.port`), OpenTelemetry Resource identity (`service.name`, `deployment.environment.name`, `service.version`), span hierarchy and trace context, and `db.system.alias` as defined in [Database component alias mapping](./trace-db-service-mapping.md).

### Separation of responsibilities

- **Beacon producers** generate, format, percent-encode, size-bound, and safely attach correlation metadata to outbound database operations, and emit standard OpenTelemetry telemetry.
- **Database monitoring collectors and downstream consumers** perform database-side collection (such as slow query logs, statement digest tables, active session views, and explain-plan scraping), extract Beacon DBM comments *before* comment stripping or SQL normalization, and correlate database telemetry with distributed traces.

## Phased rollout plan

### Phase 1: Safe SQL comment propagation for core relational databases (MVP)

Phase 1 targets PostgreSQL (`postgresql`), MySQL (`mysql`), and MariaDB (`mariadb`) through standard SQL client and driver instrumentations (for example, JDBC, Python DB-API, Go `database/sql`, Node.js `pg` and `mysql2`, PHP PDO/MySQLi, and .NET ADO.NET).

Phase 1 includes:

- `disabled`, `service`, and `full` propagation modes (defaulting to `disabled`).
- Strictly allowlisted metadata keys (`db_driver`, `env`, `route`, `service`, `traceparent`, `version`).
- Default `append` comment placement to protect leading hints and proxy routing directives.
- `SpanKind.CLIENT` span-timing on direct statement execution paths so `traceparent` carries the database client span's IDs.
- Static `service`-level comments for prepared statements (no `traceparent` at `prepare` time).
- Syntax, length, hint, and idempotency safety guards.
- Conformance verification against the [shared conformance vectors][vectors] and real-database smoke tests against PostgreSQL and MySQL.

### Phase 2: Extended relational engines and out-of-band session channels

Phase 2 covers Oracle (`oracle.db`) and Microsoft SQL Server (`microsoft.sql_server`), as well as optional opt-in per-execution trace propagation for prepared statements where supported by the engine or driver protocol.

Because mutating SQL text on these engines or across prepared-statement executions risks plan-pool fragmentation and server-side cache bloat, Phase 2 relies on out-of-band session or client-info channels (such as driver client-identifier properties or session-context attributes) behind explicit opt-in configuration gates. Adopting implementations MUST document:

- Additional round-trip latency when session attributes are transmitted separately from query execution.
- Connection-pool reset and cleanup obligations to prevent stale service or trace attribution across pooled checkouts.
- Proxy connection-pinning trade-offs when session state mutation causes transaction or statement poolers to pin backend connections.

### Phase 3: Non-SQL, reactive drivers, and additional dialects

Phase 3 covers document databases (for example, MongoDB command `comment` fields), reactive SQL drivers (for example, R2DBC, which MUST default to static `service` attribution unless a safe non-blocking per-execution channel exists), and additional SQL dialects after dedicated database system normalization and safety verification are adopted.

## Technical, compatibility, security, and operational rules

### Prepared statements and statement/plan caches

- Prepared statements MUST NOT receive dynamic `traceparent` at `prepare` time. Injecting per-execution trace IDs into prepared SQL text defeats client-side and server-side prepared-statement caches, causes plan-cache thrashing on database servers, and causes cross-request trace misattribution when pooled prepared statements are reused by subsequent requests.
- In `full` mode without an explicit Phase 2 out-of-band channel, prepared statements MUST downgrade to static `service`-level comments (emitting only process-wide static keys without `traceparent` or request-scoped `route`).
- Implementations that annotate SQL at `prepare` time MUST NOT inject a second comment on subsequent `execute` calls of that prepared handle.

### Comment placement, hints, proxies, and SQL edge cases

1. **Default `append` placement**: When `BEACON_DBM_COMMENT_POSITION=append` (the default), insert the comment at the end of the SQL statement. If the trimmed statement ends with an un-commented semicolon (`;`), insert the comment immediately before that trailing `;` while preserving `;` and any trailing ASCII whitespace after `;`. Otherwise (when there is no trailing `;`), append the comment at the very end of the SQL string after any trailing whitespace or terminating newline so that any line-comment terminator (`\n`) remains before the injected comment. In both cases, separate the comment from the immediately preceding character with a single ASCII space (`U+0020`) unless that preceding character is already ASCII whitespace.
2. **Optional `prepend` placement and hint fallback**: When `BEACON_DBM_COMMENT_POSITION=prepend`, insert `<comment> ` immediately before the first non-whitespace character (preserving any leading ASCII whitespace). However, if the statement (ignoring leading ASCII whitespace) begins with a leading optimizer hint (`/*+`), conditional directive (`/*!`), proxy routing hint prefix (`/*#`, `/*@`), or `CALL` statement (case-insensitive `CALL` followed by ASCII whitespace or `(`), or contains an optimizer hint `/*+` immediately after an initial SQL verb (such as `SELECT /*+`), the producer MUST NOT prepend before it and MUST automatically fall back to `append` (subject to all `append` safety guards).
3. **Mandatory skip guards**: Producers MUST leave the SQL unmodified when any of the following holds:
   - The SQL is empty, contains only ASCII whitespace, or contains only `;` and ASCII whitespace.
   - The statement uses driver escape call syntax (`{call ...}` or `{?= call ...}`, case-insensitive, ignoring leading ASCII whitespace).
   - The UTF-8 byte length of the original SQL exceeds `BEACON_DBM_COMMENT_MAX_SQL_LENGTH`.
   - In `append` placement (including `prepend` fallback to `append`), the final line of the SQL contains an active single-line comment (`--` or `#`, outside string literals and quoted identifiers) that is not terminated by a newline before the end of the statement. Appending before a trailing `;` on that same commented line would still fall inside the single-line comment and MUST be skipped. A single-line comment followed by a newline (`\n`) before the end of the statement is safe to append after.
4. **Idempotent duplicate-injection guard**: Producers MUST NOT inject a second Beacon DBM comment if the SQL already contains a Beacon DBM comment outside string literals and quoted identifiers. Detection MUST look for Beacon DBM comment markers (a `/*...*/` block comment containing allowlisted keys in `key='...'` syntax, such as `service='`, `traceparent='`, `db_driver='`, `env='`, `version='`, or `route='`) rather than blindly skipping unrelated application comments (such as `/* report:daily */`) or string literals containing `/*` or `--`.

### Span lifecycle and sampling

- On direct statement execution paths in `full` mode, producers MUST start the database `SpanKind.CLIENT` span *before* generating the SQL comment so `traceparent` carries the database client span's own `trace_id` and `span_id` (not the parent span's `span_id`), including when the database span is a root span with no parent.
- When `BEACON_DBM_COMMENT_ONLY_SAMPLED_TRACEPARENT=true` (the default) and the database `SpanKind.CLIENT` span is not sampled (`!isSampled()`, trace flags bit `0x01` is `0`), the producer MUST omit `traceparent`, downgrading that execution from `full` to `service`.
- When `BEACON_DBM_COMMENT_ONLY_SAMPLED_TRACEPARENT=false` in `full` mode on an eligible direct statement, the producer MAY emit `traceparent` with its actual W3C trace flags (`00` when unsampled, `01` when sampled).

### Privacy, bind parameters, and cardinality

- Only the six allowlisted keys (`db_driver`, `env`, `route`, `service`, `traceparent`, `version`) MAY appear in Beacon DBM comments. Arbitrary Resource attributes, span attributes, or custom user tags MUST NOT be emitted implicitly.
- Bind parameters (`db.query.parameter.*`), raw SQL literals, PII, credentials, tenant tokens, and unparameterized request URLs (`url.path`, `url.full`) MUST NEVER enter SQL comments.
- Bind-parameter capture settings remain independent of DBM context propagation and remain disabled by default.
- Only low-cardinality parameterized route templates (such as `http.route`) MAY populate `route`, and `route` emission is disabled by default (`BEACON_DBM_COMMENT_INCLUDE_ROUTE=false`).
- **Operator notice**: SQL comments become part of the transmitted SQL text and appear in database server logs, slow query logs, active process/session views, statement digest tables, and explain plans. Operators SHOULD evaluate log visibility and statement-cache behavior before enabling `service` or `full` mode.
- Per-field byte caps and the 256-byte total comment budget limit statement growth and reduce truncation risk under database query-text length limits.

### Anti-false-attribution and safe rollback

- Setting `BEACON_DBM_PROPAGATION_MODE=disabled` (or leaving it unset) and restarting restores completely unmodified SQL output with zero query-path comment-generation overhead.
- Producers and downstream consumers MUST distinguish execution-level trace correlation (`traceparent` present) from service-level attribution (`traceparent` absent). Neither producers nor consumers may claim exact single-execution trace attribution when `traceparent` is omitted.

## Configuration

| Environment variable | Value | Default | Meaning |
| --- | --- | --- | --- |
| `BEACON_DBM_PROPAGATION_MODE` | `disabled` \| `service` \| `full` | `disabled` | Controls DBM context propagation mode. |
| `BEACON_DBM_COMMENT_POSITION` | `append` \| `prepend` | `append` | Preferred SQL comment placement. |
| `BEACON_DBM_COMMENT_DATABASES` | Comma-separated database systems | `postgresql,mysql,mariadb` | Normalized `db.system.name` values eligible for comment injection. |
| `BEACON_DBM_COMMENT_ONLY_SAMPLED_TRACEPARENT` | `true` \| `false` | `true` | Omit `traceparent` when the database `SpanKind.CLIENT` span is unsampled. |
| `BEACON_DBM_COMMENT_MAX_SQL_LENGTH` | Positive integer (UTF-8 bytes) | `4096` | Maximum original SQL UTF-8 byte length eligible for comment injection. |
| `BEACON_DBM_COMMENT_INCLUDE_ROUTE` | `true` \| `false` | `false` | Include low-cardinality `route` on eligible direct statements. |

### Parsing and precedence rules

- Implementations MUST read configuration at process startup.
- Trim leading and trailing ASCII whitespace (`U+0009` through `U+000D` and `U+0020`) from all values before parsing.
- Parse enums (`BEACON_DBM_PROPAGATION_MODE`, `BEACON_DBM_COMMENT_POSITION`) and booleans (`BEACON_DBM_COMMENT_ONLY_SAMPLED_TRACEPARENT`, `BEACON_DBM_COMMENT_INCLUDE_ROUTE`) case-insensitively after trimming.
- For `BEACON_DBM_COMMENT_DATABASES`:
  - If unset or blank after trimming, use the default (`postgresql,mysql,mariadb`).
  - Otherwise, split on `,`, trim ASCII whitespace from each entry, skip blank entries, lowercase ASCII letters, and apply `system_aliases` from [the alias mapping vectors][alias-vectors] once (for example, `postgres` normalizes to `postgresql` and `oracle` normalizes to `oracle.db`).
  - Keep entries matching `[a-z][a-z0-9._-]*`; ignore malformed entries while preserving valid ones. If no valid entries remain, fall back to the default (`postgresql,mysql,mariadb`).
  - Match the span's normalized database system (reading the first nonblank string from `db.system.name`, then `db.system`, and applying the same normalization) against the parsed set. Only `SpanKind.CLIENT` spans on matching database systems are eligible.
- For `BEACON_DBM_COMMENT_MAX_SQL_LENGTH`: parse as a base-10 positive integer (`>= 1`). Zero, negative, or non-integer values are invalid.
- **Warn-once and fail-safe fallback**: On any invalid configuration value, implementations MUST log a single startup warning without echoing raw sensitive values and fall back to that setting's default. Application startup and telemetry collection MUST continue normally.
- **Runtime properties and precedence**: Implementations MAY provide runtime-idiomatic equivalents (for example, `-Dbeacon.dbm.propagation.mode` in Java or SDK configuration options). Explicit runtime properties take precedence over environment variables (`runtime property > environment variable > default`).
- **Interoperability with upstream SQLCommenter flags**: When an upstream OpenTelemetry instrumentation exposes experimental SQLCommenter settings, explicit Beacon DBM configuration (`BEACON_DBM_PROPAGATION_MODE` or its runtime property equivalent) takes precedence. Producers MUST NOT emit duplicate SQL comments alongside an upstream SQLCommenter implementation.

## SQL comment wire format

### Syntax and encoding

A Beacon DBM SQL comment uses SQLCommenter-compatible block comment syntax:

```sql
/*key1='val1',key2='val2'*/
```

- Keys MUST be sorted in ascending ASCII lexicographical order (`db_driver`, `env`, `route`, `service`, `traceparent`, `version`).
- Key-value pairs MUST be separated by `,` with no spaces around `,` or `=`.
- Values MUST be enclosed in single quotes (`'...'`).
- Empty, blank, or absent values MUST be omitted. If no eligible keys remain, emit no comment and leave SQL unmodified.
- Values MUST be UTF-8 encoded and percent-encoded against RFC 3986 unreserved characters (`A-Z`, `a-z`, `0-9`, `-`, `.`, `_`, `~` left unencoded; all other UTF-8 bytes encoded as uppercase `%XX`, so spaces become `%20`, single quotes become `%27`, `/` becomes `%2F`, and `*` becomes `%2A`). Encoded values MUST NEVER contain unescaped `'`, `/*`, `*/`, or ASCII control characters.

### Allowlisted keys

| Key | Source attribute | Max encoded bytes | Mode eligibility | Statement eligibility |
| --- | --- | --- | --- | --- |
| `db_driver` | Normalized instrumentation or driver identifier | `32` | `service`, `full` | Direct and prepared |
| `env` | Resource `deployment.environment.name` (fallback `deployment.environment`) | `64` | `service`, `full` | Direct and prepared |
| `route` | Low-cardinality `http.route` template (when `BEACON_DBM_COMMENT_INCLUDE_ROUTE=true`) | `64` | `service`, `full` | Direct only |
| `service` | Resource `service.name` | `96` | `service`, `full` | Direct and prepared |
| `traceparent` | Active `SpanKind.CLIENT` `SpanContext` (`00-<trace_id>-<span_id>-<flags>`) | `55` (fixed) | `full` | Direct only (Phase 1) |
| `version` | Resource `service.version` | `64` | `service`, `full` | Direct and prepared |

### Size budget and truncation order

The total UTF-8 byte length of the formatted comment (`/*...*/`) MUST NOT exceed `256` bytes.

1. Encode each eligible non-empty field within its per-field max encoded byte limit, stopping only at Unicode scalar-value boundaries so neither a `%XX` escape sequence nor a multi-byte UTF-8 character is ever split.
2. Format `/*...*/` with keys in ascending ASCII order. If total length is `<= 256` bytes, emit the comment.
3. If total length exceeds `256` bytes, reduce in this exact deterministic order, stopping as soon as total length is `<= 256` bytes:
   - **Step 1**: Omit `route` (if present).
   - **Step 2**: Process `version`, then `env`, then `service`, then `db_driver` in order. For each present field, reduce its encoded value by at least `totalBytes - 256` bytes at Unicode scalar-value boundaries; if the reduced value becomes empty, omit that key entirely.
   - **Step 3**: Never truncate `traceparent`; omit `traceparent` only if the comment still cannot fit within `256` bytes after Steps 1 and 2.

### Normative examples

Assume `service.name="orders service"`, `deployment.environment.name="prod"`, `service.version="1.0.0"`, `db_driver="jdbc-postgresql"`, `http.route="/orders/{id}"`, and `traceparent="00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"`:

- **`disabled` mode** (`SELECT 1;`):
  ```sql
  SELECT 1;
  ```
- **`service` mode** (direct or prepared statement, default `append`, `include_route=false`):
  ```sql
  SELECT 1 /*db_driver='jdbc-postgresql',env='prod',service='orders%20service',version='1.0.0'*/;
  ```
- **`full` mode, sampled direct statement** (`include_route=true`):
  ```sql
  SELECT 1 /*db_driver='jdbc-postgresql',env='prod',route='%2Forders%2F%7Bid%7D',service='orders%20service',traceparent='00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',version='1.0.0'*/;
  ```
- **`full` mode, prepared statement** (downgrades to static `service`-level comment; omits `traceparent` and `route`):
  ```sql
  SELECT * FROM orders WHERE id = ? /*db_driver='jdbc-postgresql',env='prod',service='orders%20service',version='1.0.0'*/
  ```
- **`full` mode, unsampled direct statement** (`only_sampled_traceparent=true`, `include_route=false`):
  ```sql
  SELECT 1 /*db_driver='jdbc-postgresql',env='prod',service='orders%20service',version='1.0.0'*/;
  ```
- **Leading optimizer hint protection in `prepend` mode** (`/*+ SEQ_SCAN(orders) */ SELECT * FROM orders;` falls back to `append`):
  ```sql
  /*+ SEQ_SCAN(orders) */ SELECT * FROM orders /*db_driver='jdbc-postgresql',env='prod',service='orders%20service',version='1.0.0'*/;
  ```

## Conformance

Use the [shared conformance vectors][vectors] to verify configuration parsing, comment formatting and budgeting, and SQL injection edge cases across implementations.

Adopting language repositories MUST satisfy these verification gates before claiming Phase 1 support:

1. **Configuration parsing**: Verify unset/default behavior, case-insensitive and whitespace-trimmed enum/boolean parsing, invalid value warn-once fallback, `system_aliases` normalization for `BEACON_DBM_COMMENT_DATABASES`, and `runtime property > environment variable` precedence.
2. **Wire formatting and budgeting**: Verify ascending ASCII key ordering, RFC 3986 percent-encoding (`%20`, `%27`, `%2F`, `%2A`), omission of empty fields, scalar-safe truncation, and the 256-byte comment cap.
3. **SQL edge cases**: Pass all SQL placement, hint-fallback, escape-call, trailing-comment, max-length, string-literal, duplicate-guard, prepared-statement downgrade, and sampling downgrade vectors.
4. **Span SQL isolation and span timing**: Confirm `db.query.text` / `db.statement` preserves the unannotated SQL and `traceparent` carries the database `SpanKind.CLIENT` span's `trace_id` and `span_id` (including root database spans with no parent).
5. **Pooled prepared-statement reuse**: Execute a pooled prepared statement across two distinct request traces (`trace_1` followed by `trace_2`) in `full` mode; confirm statement reuse is preserved and zero `traceparent` leakage occurs across requests.
6. **Real-database smoke verification**: Execute representative statements against live PostgreSQL and MySQL servers, confirming successful execution and observable DBM comments in database-side query views or logs.

[alias-vectors]: ../test-vectors/trace-db-service-mapping.json
[vectors]: ../test-vectors/trace-dbm-context-propagation.json
