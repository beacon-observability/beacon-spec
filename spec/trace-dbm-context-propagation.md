# Trace database monitoring context propagation

This development contract defines how Beacon propagates application service identity, database target metadata, and W3C Trace Context onto outbound SQL statements (Database Monitoring, DBM). Consistent context propagation lets database monitoring collectors and observability backends attribute database load to calling services and correlate query executions with distributed traces. Each language repository tracks instrumentation support and release status independently.

## Scope and non-goals

### In scope (Common SQL contract and Phase 1 baseline)

- The configuration settings (`BEACON_DBM_PROPAGATION_MODE`, `BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT`) and 8-key SQL comment wire format define a common contract for supported synchronous SQL clients and [verified asynchronous submissions](#asynchronous-submission).
- Adopting language repositories MUST document which database systems, drivers, and versions they support and have verified. **PostgreSQL (`postgresql`), MySQL (`mysql`), and MariaDB (`mariadb`)** are the **Phase 1 baseline engines** required for initial rollout and real-database smoke verification; other SQL engines may adopt this same contract without changing this specification once verified.
- Outbound SQL comment propagation only, with zero extra database round trips.
- Two configuration settings only: `BEACON_DBM_PROPAGATION_MODE` and `BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT`.
- Eight allowlisted comment keys only (OpenTelemetry semantic convention attribute names plus W3C `traceparent`): `db.namespace`, `db.system.alias`, `db.system.name`, `deployment.environment.name`, `server.address`, `service.name`, `service.version`, and `traceparent`.
- Direct statement execution on verified non-plan-cache-sensitive engines supports both `service` and `full` (`traceparent`) modes; prepared statements (`prepare*`) support static `service`-level comments at prepare time only and MUST NOT include `traceparent`.

### Plan-cache-sensitive engine guard

- Database engines whose server-side shared SQL plan pools are sensitive to per-execution SQL text variation — specifically **Oracle (`oracle.db`)** Shared Pool and **Microsoft SQL Server (`microsoft.sql_server`)** Plan Cache — MUST NOT receive dynamic `traceparent` in SQL comments.
- In `full` mode, unless a future Phase 2 out-of-band session channel is implemented and explicitly enabled, these engines MUST downgrade SQL comment injection to static `service`-level metadata only (omitting `traceparent`).
- Unknown or unverified SQL engines where SQL comment `traceparent` safety has not been established SHOULD likewise default to static `service`-level comments in `full` mode until verified by the adopting repository.

### Non-goals (out of scope for Phase 1)

- Out-of-band session or client-info channels (such as Oracle `V$SESSION.ACTION`, SQL Server `CONTEXT_INFO`, or PostgreSQL `ApplicationName` for prepared statements). These are deferred to planned Phase 2 work and are NOT normative Phase 1 requirements.
- Non-SQL/document databases (such as MongoDB) and reactive SQL drivers (such as R2DBC).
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

- **Phase 1 (Normative — Common SQL Comment Propagation)**: SQL client contract with PostgreSQL, MySQL, and MariaDB as the required Phase 1 baseline engines, using the two configuration settings, eight allowlisted keys, prepend-by-default placement with lightweight dialect guards, prepared-statement and plan-cache `service`-only downgrades, and verification against the [shared conformance vectors][vectors] plus live PostgreSQL/MySQL smoke tests. Additional verified SQL engines can adopt the same contract without modifying this specification.
- **Phase 2 (Planned — Out-of-Band Session Channels)**: Out-of-band session/client-info channels for plan-cache-sensitive engines (such as Oracle and Microsoft SQL Server) and optional opt-in prepared-statement trace attribution behind explicit opt-in flags documenting round-trip latency, connection-pool cleanup, and proxy connection-pinning trade-offs.

## Configuration

| Environment variable | Value | Default | Meaning |
| --- | --- | --- | --- |
| `BEACON_DBM_PROPAGATION_MODE` | `disabled` \| `service` \| `full` | `disabled` | Master switch that turns SQL comment injection off (`disabled`) or on (`service` or `full`). See mode details below. |
| `BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT` | `false` \| `true` | `false` | Controls comment position when propagation is enabled (`false` = prepend, `true` = always append). Ignored when mode is `disabled`. See placement details below. |

### Propagation modes (`BEACON_DBM_PROPAGATION_MODE`)

- **`disabled` (default)**: Turns SQL comment injection completely off. SQL is sent byte-for-byte unchanged with zero query-rewriting overhead, and `BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT` is ignored. Keep this as the default safe state or use it to roll back immediately.
- **`service`**: Turns SQL comment injection **on** with static, low-cardinality service and database metadata only (`db.namespace`, `db.system.alias`, `db.system.name`, `deployment.environment.name`, `server.address`, `service.name`, `service.version`). It works on both direct statements and prepared statements without changing the SQL template across requests (preserving prepared-statement and server plan caches), and works even when tracing is disabled or unsampled. Use this to attribute database load to calling services, environments, and versions.
- **`full`**: Turns SQL comment injection **on** with all `service` metadata **plus** W3C `traceparent` (the active `SpanKind.CLIENT` database span's `trace_id` and `span_id`) to correlate an individual query execution with its specific trace span. In the following cases, `full` automatically downgrades to static `service`-level comments (omitting `traceparent`) for safety:
  1. **Prepared statements (`prepare*`)**: Never injects `traceparent` at prepare time, preventing statement-cache misses and cross-request trace leakage on pooled statements.
  2. **Plan-cache-sensitive engines (`oracle.db`, `microsoft.sql_server`)**: Never injects dynamic `traceparent` into SQL comments, protecting shared SQL plan pools from hard-parse churn (and unknown/unverified engines SHOULD default to static `service`-level comments until verified).
  3. **No valid `SpanKind.CLIENT` span context** (for example, when tracing is disabled): Emits static `service`-level comments without `traceparent`.

| Mode | SQL comments injected? | Direct statement (`postgresql` / `mysql` / `mariadb`) | Prepared statement (all engines) | Oracle / SQL Server (Phase 1) |
| --- | --- | --- | --- | --- |
| `disabled` | No | Unmodified SQL | Unmodified SQL | Unmodified SQL |
| `service` | Yes | Static service + DB metadata | Static service + DB metadata | Static service + DB metadata |
| `full` | Yes | Static metadata + `traceparent` (when valid `CLIENT` span exists) | Static service + DB metadata only (`traceparent` omitted) | Static service + DB metadata only (`traceparent` omitted) |

### Comment placement option (`BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT`)

This setting ONLY takes effect when `BEACON_DBM_PROPAGATION_MODE` is `service` or `full`. When `BEACON_DBM_PROPAGATION_MODE=disabled`, no comment is injected regardless of this flag.

- **`false` (default — prepend)**: Places the comment at the start of the query (`/*...*/ SELECT ...`), falling back to append only where required by SQL syntax rules (such as `CALL`, MySQL/MariaDB `{call ...}`, or PostgreSQL `/*+`). Many databases truncate long SQL text from the end in monitoring views and slow-query logs (often at 1024 bytes); placing metadata at the beginning prevents truncation from dropping correlation tags.
- **`true` (always append)**: Places the comment at the end of the query (`SELECT ... /*...*/;`, before a trailing semicolon). Use `true` when database proxies, routers, or firewalls expect specific SQL keywords or routing hints at the very beginning of every statement.

```sh
# Enable service-level SQL comment injection (default: disabled)
export BEACON_DBM_PROPAGATION_MODE='service'

# Or enable execution-level traceparent + service SQL comments, always appended
export BEACON_DBM_PROPAGATION_MODE='full'
export BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT='true'
```

### Parsing and precedence rules

- Implementations MUST read configuration at process startup and cache static process-level Resource fields (`service.name`, `deployment.environment.name`, `service.version`).
- **Blank and unset values**: Consistent with [Database component alias mapping](./trace-db-service-mapping.md), a string is **blank** if it is empty after trimming leading and trailing ASCII whitespace (`U+0009` through `U+000D` and `U+0020`). An unset, `null`, or blank value MUST be treated as **unset** and MUST NOT emit a startup warning (for example, container or Helm configurations passing `BEACON_DBM_PROPAGATION_MODE=""`).
- **Precedence and validation order**: Implementations MAY expose runtime-idiomatic equivalents (for example, `-Dbeacon.dbm.propagation.mode` and `-Dbeacon.dbm.always-append-sql-comment`). For each setting independently, select the highest-precedence **nonblank** configured source (`runtime property > environment variable > default`): if a higher-precedence source is unset or blank, fall through to the next lower-precedence source. Once a nonblank value is selected, trim leading and trailing ASCII whitespace and parse it case-insensitively. If the selected nonblank value is invalid, implementations MUST log a single startup warning without echoing raw sensitive values and fail closed directly to that setting's **default** (`disabled` for `BEACON_DBM_PROPAGATION_MODE`; `false` for `BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT`), rather than falling through to a lower-precedence environment variable. Application startup and telemetry collection MUST continue normally.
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
| `traceparent` | Active `SpanKind.CLIENT` `SpanContext` (`00-<32-hex-trace_id>-<16-hex-span_id>-<2-hex-flags>`) | `full` | Direct only on non-plan-cache-sensitive engines (NEVER at `prepare*` or in Oracle/SQL Server SQL comments) |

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
5. The target database is `microsoft.sql_server` (when supported) and the SQL is a prepared statement or starts with `{` (driver escape calls such as `{call ...}`).

When **appending** (whether via `BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT=true` or via `prepend` fallback to append):

- **Evaluation order**: Producers MUST evaluate the active trailing single-line comment skip guard (defined under [Lightweight skip and idempotency guards](#lightweight-skip-and-idempotency-guards)) **before** looking for a trailing semicolon (`;`). Thus, a statement such as `SELECT 1 -- note;` MUST be left unmodified rather than inserting a comment before `;` inside the `--` comment.
- If the skip guard does not trigger and the SQL (ignoring trailing ASCII whitespace) ends with an un-commented semicolon (`;`) outside single-quoted string literals, single-line comments, and `/*...*/` block comments, insert the comment immediately before that trailing `;` while preserving `;` and any trailing ASCII whitespace after `;`.
- Otherwise, append the comment at the very end of the SQL after any trailing whitespace or terminating newline so that any line-comment terminator (`\n`) remains before the injected comment.
- Separate the appended comment from the immediately preceding character with a single ASCII space (`U+0020`) unless that preceding character is already ASCII whitespace.

### Lightweight skip and idempotency guards

Producers MUST leave the SQL unmodified when any of the following holds:

- `BEACON_DBM_PROPAGATION_MODE=disabled`.
- The operation is not executed through a supported synchronous client or a verified asynchronous submission boundary, or the normalized target database system (`db.system.name`, fallback `db.system`, normalized via `system_aliases`) is absent or blank. (If a span is attached to the operation, it MUST be `SpanKind.CLIENT`; static `service`-level metadata MUST still be injected when no active database span exists, such as during `prepare*` or when tracing is disabled.)
- The SQL is null, empty, blank (ASCII whitespace only), or contains only `;` and ASCII whitespace.
- The target database is `postgresql` and the SQL (ignoring leading ASCII whitespace) starts with `{` (driver escape syntax such as `{call ...}`).
- Appending (via `BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT=true` or `prepend` fallback) to a statement whose final line contains an active single-line comment (`--` on all SQL engines, where `mysql` and `mariadb` require `--` to be followed by an ASCII whitespace or control character `U+0000`–`U+0020` or end-of-input; plus `#` for `mysql` and `mariadb`) without a following line terminator (`\n` on `mysql` and `mariadb`; `\n` or `\r` on other SQL engines) before the end of the SQL, or when quote/comment boundaries are unclosed or ambiguous at the end of the SQL (including an unclosed quote, quoted identifier, or `/*...*/` block comment, or on `mysql`/`mariadb` when `\` appears inside `'...'` or `"..."` without known `NO_BACKSLASH_ESCAPES` connection state).
  - **Lightweight quote-aware scan (no full SQL AST parser required)**: Check for active single-line comments using a single linear scan that tracks:
    - Single-quoted string literals (`'...'`, respecting SQL `''` escaped quotes; backslash escapes `\'` and `\\` in PostgreSQL `E'...'`/`e'...'` escape strings; PostgreSQL dollar-quoted strings `$$...$$` / `$tag$...$tag$` supporting Unicode identifier tags; and Oracle `q'...'` / `nq'...'` alternative quoting delimiters). On `mysql` and `mariadb`, backslash escaping inside `'...'` and `"..."` depends on the server's `NO_BACKSLASH_ESCAPES` SQL mode; because producers operate with zero extra database round trips, conservatively treat `\` inside `'...'` or `"..."` on `mysql` and `mariadb` as an ambiguous boundary and skip append unless the instrumentation knows `NO_BACKSLASH_ESCAPES` state from protocol flags.
    - Quoted identifiers (`"..."` with `""` escapes across SQL engines; `` `...` `` with `` `` `` escapes for `mysql`/`mariadb`; and `[...]` with `]]` escapes for `microsoft.sql_server`).
    - `/*...*/` block comments (tracking nesting depth on `postgresql` and `microsoft.sql_server`).
    Reset single-line comment state only on `\n` for `mysql` and `mariadb` (so CRLF `\r\n` terminates the comment at `\n`, while a trailing bare `\r` does not), and on `\n` or `\r` for other SQL engines. Only `--` (followed by `U+0000`–`U+0020` or end-of-input on `mysql`/`mariadb`) or `#` (on `mysql`/`mariadb`) outside the above literals, identifiers, and block comments starts an active single-line comment. Consequently, `'--'`/`'#'` inside string literals (such as `SELECT '--' AS dash;` or `SELECT '#' AS hash;`), apostrophes inside quoted identifiers (such as `SELECT "it's" -- note;` or `` SELECT `it's` -- note; ``), and arithmetic such as MySQL `SELECT 1--1;` are handled accurately.
- A Beacon DBM comment is already present at the injection boundary: check for an unquoted `/*...*/` block containing any allowlisted `<key>='` marker (`db.namespace='`, `db.system.alias='`, `db.system.name='`, `deployment.environment.name='`, `server.address='`, `service.name='`, `service.version='`, or `traceparent='`) at the start (after leading ASCII whitespace) or at the end (before optional trailing `;` and trailing ASCII whitespace). This prevents duplicate injection without requiring a full SQL lexer.

### Prepared statements, span lifecycle, and privacy

- **Prepared statements**: Prepared statements (`prepare*`) MUST NOT receive `traceparent` at prepare time. In `full` mode, prepared statements MUST downgrade to static `service`-level comments (omitting `traceparent`).
- **Plan-cache-sensitive engines**: In `full` mode without a Phase 2 out-of-band session channel, `oracle.db` and `microsoft.sql_server` MUST downgrade to static `service`-level comments (omitting `traceparent`).
- **Span timing and sampling**: On eligible direct statement execution paths in `full` mode, producers MUST start the database `SpanKind.CLIENT` span *before* formatting the SQL comment so `traceparent` carries the database client span's own `trace_id` and `span_id` (including root database spans with no parent). Whenever the span context is valid, emit `traceparent` with the span's actual W3C trace flags (`01` when sampled, `00` when unsampled); omit `traceparent` only when no valid span context exists. Implementations MUST resolve the sampling decision before sending the query; consumers should note that `00` indicates an unsampled span that may not be retained by downstream trace backends.
- **Privacy and bind parameters**: Bind parameters (`db.query.parameter.*`), raw SQL literals, PII, and credentials MUST NEVER enter SQL comments. Bind-parameter capture settings remain independent and disabled by default.
- **Operator notice**: SQL comments become part of the transmitted SQL text and are visible in database server logs, slow query logs, active session/process views, and statement digest tables.

### Asynchronous submission

An asynchronous driver MAY participate when the adopting repository verifies a synchronous point before enqueue or send where the producer controls the outbound SQL for one operation. Verification applies per driver version and API path, including pool wrappers. All existing mode, placement, privacy and skip rules apply. If this boundary is missing or unsafe, producers MUST skip injection even in `service` mode.

- **Ownership**. For direct execution in `full` mode, resolve sampling and capture the operation’s own database `CLIENT` context at submission as specified above. Producers MUST NOT borrow a parent, sibling, connection or completion-time context, or create a second span for DBM. A missing or invalid context at an otherwise safe boundary allows only static metadata. If ownership or sampling is still unresolved, skip injection.
- **Isolation**. Producers MUST annotate only an execution-local copy, preserve bindings and caller-owned options, and restore the caller’s active context on return or throw. Queued, overlapping and nested operations MUST retain independent SQL and span state even on the same connection. No dynamic comment may enter reusable state.
- **Preparation**. Named, cached and implicitly prepared statements follow the prepared rule. Only a verified prepare boundary may add static metadata. Executing or reusing a prepared handle MUST NOT rewrite SQL. Skip injection if the driver’s preparation or cache behavior cannot be determined safely.
- **Completion**. Producers MUST preserve return values, callback receiver, arguments and invocation behavior, Promise fulfillment and rejection, and synchronous throws. End each started database span and release its operation state exactly once on terminal success, failure or confirmed cancellation, including submission failure. Late signals MUST NOT end another span or end a span twice. DBM failures MUST leave the original call intact without retrying it.

## Conformance

Use the [shared conformance vectors][vectors] to verify configuration parsing, 8-key formatting and encoding, placement rules, safety skip guards, plan-cache-sensitive engine downgrades, idempotency, prepared-statement downgrade, and sampled/unsampled `traceparent` emission.

Adopting language repositories MUST satisfy these verification gates before claiming Phase 1 support:

1. **Configuration and formatting**: Pass all `config_cases` and `format_cases`, including blank/unset value handling without warnings, runtime property precedence, invalid value fail-closed warn-once fallback, `db.system.alias` omission when unset and emission when configured, and RFC 3986 percent-encoding.
2. **SQL placement and edge cases**: Pass all `sql_cases` (each specifying an explicit boolean `context.supported`), including default prepend, `always_append` with and without trailing `;`, `CALL` and PostgreSQL `/*+` append fallback, MySQL vs. PostgreSQL vs. SQL Server `{call ...}` handling, SQL Server prepared-statement append placement, trailing `--` and MySQL `#` skip (including semicolons inside line comments, MySQL `1--1` arithmetic, nested PostgreSQL `/* ... /* ... */ ... */` block comments, and bare `\r` vs. `\r\n`), quote-aware and dialect-identifier-aware append boundary checks (`'--'`, `'#'`, `"it's"`, `E'it\'s'`, `` `it's` ``, PostgreSQL Unicode `$tag$` / identifier `$`, and Oracle `q'[it's]'`), newline-terminated `--`/`#` append, boundary duplicate-injection guards, non-`CLIENT` span / missing system / empty-or-semicolon-only SQL skips, `oracle.db`/`microsoft.sql_server` plan-cache downgrade, missing/invalid `traceparent` downgrade, and common-contract support for additional verified SQL engines.
3. **Span SQL isolation and timing**: Verify `db.query.text` / `db.statement` excludes the injected DBM comment and `traceparent` carries the database `SpanKind.CLIENT` span's IDs.
4. **Pooled prepared-statement reuse**: Execute a pooled prepared statement across two distinct request traces in `full` mode and verify zero `traceparent` leakage across requests.
5. **Real-database smoke verification**: Execute representative statements against live PostgreSQL and MySQL servers (Phase 1 baseline engines), confirming successful query execution and observable comments in database-side query views or logs.

Repositories claiming asynchronous support MUST also pass the [asynchronous vectors][async-vectors] and verify the lifecycle above with each claimed driver API against live databases. Use the shared SQL template and the indicated per-operation `client` context (null means no database span). Submit operations in order before delivering the listed signals, except that `reuse` follows successful preparation and sends no SQL text (`expected_sql: null`). Compare outbound SQL at submission and the ordered span endings, and verify unchanged inputs, span SQL, callback and Promise behavior, and cleanup after failure and cancellation. The vectors model the contract only. They establish no driver support.

[async-vectors]: ../test-vectors/trace-dbm-context-propagation-async.json
[alias-vectors]: ../test-vectors/trace-db-service-mapping.json
[vectors]: ../test-vectors/trace-dbm-context-propagation.json
