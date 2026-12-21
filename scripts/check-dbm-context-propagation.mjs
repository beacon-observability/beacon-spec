import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const json = (path) => JSON.parse(readFileSync(resolve(root, path), 'utf8'));

const { system_aliases: systemAliases } = json('test-vectors/trace-db-service-mapping.json');
const vectors = json('test-vectors/trace-dbm-context-propagation.json');

const ASCII_WS_RE = /[\u0009-\u000D\u0020]/;
const TRIM_ASCII_RE = /^[\u0009-\u000D\u0020]+|[\u0009-\u000D\u0020]+$/g;
const ALLOWLIST_KEYS = [
  'db.namespace',
  'db.system.alias',
  'db.system.name',
  'deployment.environment.name',
  'server.address',
  'service.name',
  'service.version',
  'traceparent',
];
const BEACON_MARKERS = ALLOWLIST_KEYS.map((key) => `${key}='`);
const PLAN_CACHE_SENSITIVE = new Set(vectors.plan_cache_sensitive_databases);
const VALID_MODES = new Set(['disabled', 'service', 'full']);
const VALID_STATEMENTS = new Set(['direct', 'prepared']);

const isAsciiWhitespace = (ch) => ASCII_WS_RE.test(ch);
const trimAscii = (value) => value.replace(TRIM_ASCII_RE, '');
const lowerAscii = (value) => value.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function firstNonBlankString(attributes, ...keys) {
  for (const key of keys) {
    const value = attributes?.[key];
    if (typeof value === 'string' && trimAscii(value) !== '') return value;
  }
  return null;
}

function normalizeDbSystem(attributes) {
  const raw = firstNonBlankString(attributes, 'db.system.name', 'db.system');
  if (raw === null) return null;
  const normalized = lowerAscii(trimAscii(raw));
  return Object.hasOwn(systemAliases, normalized) ? systemAliases[normalized] : normalized;
}

function isValidTraceparent(traceparent) {
  if (typeof traceparent !== 'string') return false;
  const trimmed = trimAscii(traceparent);
  if (!/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/.test(trimmed)) return false;
  const [, traceId, spanId] = trimmed.split('-');
  return traceId !== '00000000000000000000000000000000' && spanId !== '0000000000000000';
}

function percentEncodeRfc3986(value) {
  const bytes = Buffer.from(value, 'utf8');
  let out = '';
  for (const byte of bytes) {
    const isUnreserved = (byte >= 0x41 && byte <= 0x5A)
      || (byte >= 0x61 && byte <= 0x7A)
      || (byte >= 0x30 && byte <= 0x39)
      || byte === 0x2D || byte === 0x2E || byte === 0x5F || byte === 0x7E;
    out += isUnreserved
      ? String.fromCharCode(byte)
      : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

function parseConfig(env = {}, properties = {}) {
  const selectNonBlank = (propKey, envKey) => {
    for (const [source, key] of [[properties, propKey], [env, envKey]]) {
      const value = source?.[key];
      if (typeof value === 'string' && trimAscii(value) !== '') return trimAscii(value);
    }
    return null;
  };

  let warnOnce = false;
  let propagationMode = 'disabled';
  const rawMode = selectNonBlank('beacon.dbm.propagation.mode', 'BEACON_DBM_PROPAGATION_MODE');
  if (rawMode !== null) {
    const candidate = lowerAscii(rawMode);
    if (VALID_MODES.has(candidate)) propagationMode = candidate;
    else warnOnce = true;
  }

  let alwaysAppend = false;
  const rawAppend = selectNonBlank(
    'beacon.dbm.always-append-sql-comment',
    'BEACON_DBM_ALWAYS_APPEND_SQL_COMMENT',
  );
  if (rawAppend !== null) {
    const candidate = lowerAscii(rawAppend);
    if (candidate === 'true') alwaysAppend = true;
    else if (candidate !== 'false') warnOnce = true;
  }

  return {
    propagation_mode: propagationMode,
    always_append_sql_comment: alwaysAppend,
    warn_once: warnOnce,
  };
}

function formatComment(attributes = {}, traceparent = null) {
  const values = {
    'db.namespace': firstNonBlankString(attributes, 'db.namespace', 'db.name'),
    'db.system.alias': firstNonBlankString(attributes, 'db.system.alias'),
    'db.system.name': normalizeDbSystem(attributes),
    'deployment.environment.name': firstNonBlankString(
      attributes,
      'deployment.environment.name',
      'deployment.environment',
    ),
    'server.address': firstNonBlankString(attributes, 'server.address'),
    'service.name': firstNonBlankString(attributes, 'service.name'),
    'service.version': firstNonBlankString(attributes, 'service.version'),
    traceparent: isValidTraceparent(traceparent) ? trimAscii(traceparent) : null,
  };

  const parts = [];
  for (const key of ALLOWLIST_KEYS) {
    if (values[key] !== null) parts.push(`${key}='${percentEncodeRfc3986(values[key])}'`);
  }
  return parts.length > 0 ? `/*${parts.join(',')}*/` : '';
}

function scanSql(sql, dbSystem) {
  const isMySqlFamily = dbSystem === 'mysql' || dbSystem === 'mariadb';
  const isPostgres = dbSystem === 'postgresql';
  const isSqlServer = dbSystem === 'microsoft.sql_server';
  const isOracle = dbSystem === 'oracle.db';
  const isPgIdentChar = (idx) => idx >= 0 && (sql.charCodeAt(idx) >= 0x80 || /[A-Za-z0-9_$]/.test(sql[idx]));
  let inSingleQuote = false;
  let singleQuoteBackslashEscape = false;
  let oracleQuoteEnd = null;
  let inDoubleQuote = false;
  let inBacktick = false;
  let inBracket = false;
  let dollarTag = null;
  let blockCommentDepth = 0;
  let inLineComment = false;
  let ambiguousDelimiter = false;
  let blockStart = -1;
  let firstNonWsAt = -1;
  let leadingBlockComment = null;
  let lastBlockComment = null;
  let afterLastBlockNonWs = '';
  let hasHintBlock = false;
  let lastNonWsIsUncommentedSemicolon = false;
  let trailingSemicolonIndex = -1;

  const markToken = (text) => {
    lastNonWsIsUncommentedSemicolon = false;
    trailingSemicolonIndex = -1;
    if (lastBlockComment !== null) afterLastBlockNonWs += text;
  };

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = i + 1 < sql.length ? sql[i + 1] : '';

    if (inLineComment) {
      if (ch === '\n' || (!isMySqlFamily && ch === '\r')) inLineComment = false;
      continue;
    }

    if (blockCommentDepth > 0) {
      if ((isPostgres || isSqlServer) && ch === '/' && next === '*') {
        blockCommentDepth += 1;
        i += 1;
        continue;
      }
      if (ch === '*' && next === '/') {
        blockCommentDepth -= 1;
        if (blockCommentDepth === 0) {
          const blockText = sql.slice(blockStart, i + 2);
          if (firstNonWsAt === blockStart) leadingBlockComment = blockText;
          lastBlockComment = blockText;
          afterLastBlockNonWs = '';
        }
        i += 1;
      }
      continue;
    }

    if (inSingleQuote) {
      if ((isMySqlFamily || singleQuoteBackslashEscape) && ch === '\\') {
        if (isMySqlFamily) ambiguousDelimiter = true;
        i += 1;
      } else if (ch === '\'' && next === '\'') i += 1;
      else if (ch === '\'') {
        inSingleQuote = false;
        singleQuoteBackslashEscape = false;
      }
      markToken(ch);
      continue;
    }

    if (oracleQuoteEnd !== null) {
      if (ch === oracleQuoteEnd && next === '\'') {
        oracleQuoteEnd = null;
        i += 1;
      }
      markToken(ch);
      continue;
    }

    if (inDoubleQuote) {
      if (isMySqlFamily && ch === '\\') {
        ambiguousDelimiter = true;
        i += 1;
      } else if (ch === '"' && next === '"') i += 1;
      else if (ch === '"') inDoubleQuote = false;
      markToken(ch);
      continue;
    }

    if (inBacktick) {
      if (ch === '`' && next === '`') i += 1;
      else if (ch === '`') inBacktick = false;
      markToken(ch);
      continue;
    }

    if (inBracket) {
      if (ch === ']' && next === ']') i += 1;
      else if (ch === ']') inBracket = false;
      markToken(ch);
      continue;
    }

    if (dollarTag !== null) {
      if (sql.startsWith(dollarTag, i)) {
        i += dollarTag.length - 1;
        dollarTag = null;
      }
      markToken(ch);
      continue;
    }

    if (isAsciiWhitespace(ch)) continue;
    if (firstNonWsAt === -1) firstNonWsAt = i;

    if (ch === '\'') {
      if (isOracle && i > 0 && (sql[i - 1] === 'q' || sql[i - 1] === 'Q') && i + 1 < sql.length) {
        const prefixIdx = (i >= 2 && (sql[i - 2] === 'n' || sql[i - 2] === 'N')) ? i - 2 : i - 1;
        if (!isPgIdentChar(prefixIdx - 1)) {
          const openDelim = sql[i + 1];
          oracleQuoteEnd = { '[': ']', '{': '}', '(': ')', '<': '>' }[openDelim] ?? openDelim;
          i += 1;
          markToken(ch);
          continue;
        }
      }
      inSingleQuote = true;
      singleQuoteBackslashEscape = isPostgres
        && i > 0
        && (sql[i - 1] === 'E' || sql[i - 1] === 'e')
        && !isPgIdentChar(i - 2);
      markToken(ch);
      continue;
    }

    if (ch === '"') {
      inDoubleQuote = true;
      markToken(ch);
      continue;
    }

    if (isMySqlFamily && ch === '`') {
      inBacktick = true;
      markToken(ch);
      continue;
    }

    if (isSqlServer && ch === '[') {
      inBracket = true;
      markToken(ch);
      continue;
    }

    if (isPostgres && ch === '$' && !isPgIdentChar(i - 1)) {
      const match = /^\$(?:[A-Za-z_\u0080-\u{10FFFF}][A-Za-z0-9_\u0080-\u{10FFFF}]*)?\$/u.exec(sql.slice(i));
      if (match) {
        dollarTag = match[0];
        i += dollarTag.length - 1;
        markToken(ch);
        continue;
      }
    }

    if (ch === '-' && next === '-') {
      if (!isMySqlFamily || i + 2 === sql.length || sql.charCodeAt(i + 2) <= 0x20) {
        inLineComment = true;
        markToken('--');
        i += 1;
        continue;
      }
    }

    if (isMySqlFamily && ch === '#') {
      inLineComment = true;
      markToken('#');
      continue;
    }

    if (ch === '/' && next === '*') {
      blockCommentDepth = 1;
      blockStart = i;
      markToken('');
      if (i + 2 < sql.length && sql[i + 2] === '+') hasHintBlock = true;
      i += 1;
      continue;
    }

    if (ch === ';') {
      lastNonWsIsUncommentedSemicolon = true;
      trailingSemicolonIndex = i;
      if (lastBlockComment !== null) afterLastBlockNonWs += ';';
      continue;
    }

    markToken(ch);
  }

  return {
    endsInLineComment: inLineComment,
    unclosedDelimiter: inSingleQuote || oracleQuoteEnd !== null || inDoubleQuote || inBacktick || inBracket || blockCommentDepth > 0 || dollarTag !== null || ambiguousDelimiter,
    hasHintBlock,
    leadingBlockComment,
    trailingBlockComment:
      lastBlockComment !== null && (afterLastBlockNonWs === '' || afterLastBlockNonWs === ';')
        ? lastBlockComment
        : null,
    trailingSemicolonIndex: lastNonWsIsUncommentedSemicolon ? trailingSemicolonIndex : -1,
  };
}

function applyDbmComment(config, context, sql) {
  if (config.propagation_mode === 'disabled') return sql;
  if (context.supported !== true) return sql;
  if (context.span_kind !== null && context.span_kind !== undefined && context.span_kind !== 'CLIENT') {
    return sql;
  }

  const dbSystem = normalizeDbSystem(context.attributes);
  if (dbSystem === null) return sql;
  if (typeof sql !== 'string' || /^[\u0009-\u000D\u0020;]*$/.test(sql)) return sql;

  const leadingWs = sql.match(/^[\u0009-\u000D\u0020]*/)?.[0] ?? '';
  const leadingTrimmed = sql.slice(leadingWs.length);
  if (dbSystem === 'postgresql' && leadingTrimmed.startsWith('{')) return sql;

  const canEmitTraceparent = config.propagation_mode === 'full'
    && context.statement_type === 'direct'
    && !PLAN_CACHE_SENSITIVE.has(dbSystem)
    && context.span_kind === 'CLIENT';
  const comment = formatComment(context.attributes, canEmitTraceparent ? context.traceparent : null);
  if (comment === '') return sql;

  const scan = scanSql(sql, dbSystem);
  const hasBeaconMarker = (block) => typeof block === 'string'
    && BEACON_MARKERS.some((marker) => block.includes(marker));
  if (hasBeaconMarker(scan.leadingBlockComment) || hasBeaconMarker(scan.trailingBlockComment)) {
    return sql;
  }

  const mustAppend = config.always_append_sql_comment === true
    || /^call(?:[\u0009-\u000D\u0020]|\()/i.test(leadingTrimmed)
    || ((dbSystem === 'mysql' || dbSystem === 'mariadb') && leadingTrimmed.startsWith('{'))
    || (dbSystem === 'postgresql' && scan.hasHintBlock)
    || (dbSystem === 'microsoft.sql_server'
      && (context.statement_type === 'prepared' || leadingTrimmed.startsWith('{')));

  if (!mustAppend) return `${leadingWs}${comment} ${leadingTrimmed}`;

  // Evaluate active trailing single-line comment and unclosed-delimiter guards before checking trailing ';'.
  if (scan.endsInLineComment || scan.unclosedDelimiter) return sql;

  if (scan.trailingSemicolonIndex !== -1) {
    const beforeSemi = sql.slice(0, scan.trailingSemicolonIndex);
    const fromSemi = sql.slice(scan.trailingSemicolonIndex);
    const sep = beforeSemi.length > 0 && isAsciiWhitespace(beforeSemi[beforeSemi.length - 1]) ? '' : ' ';
    return `${beforeSemi}${sep}${comment}${fromSemi}`;
  }

  const sep = sql.length > 0 && isAsciiWhitespace(sql[sql.length - 1]) ? '' : ' ';
  return `${sql}${sep}${comment}`;
}

function assertUniqueNames(entries, section) {
  const seen = new Set();
  for (const entry of entries) {
    assert.equal(typeof entry.name, 'string', `${section}: name must be string`);
    assert(entry.name.length > 0, `${section}: name must be non-empty`);
    assert(!seen.has(entry.name), `${section}: duplicate name ${entry.name}`);
    seen.add(entry.name);
  }
}

assert.equal(vectors.spec, 'spec/trace-dbm-context-propagation.md');
assert.deepEqual(vectors.phase1_baseline_databases, ['postgresql', 'mysql', 'mariadb']);
assert.deepEqual(vectors.plan_cache_sensitive_databases, ['oracle.db', 'microsoft.sql_server']);
assert(Array.isArray(vectors.config_cases) && vectors.config_cases.length > 0);
assert(Array.isArray(vectors.format_cases) && vectors.format_cases.length > 0);
assert(Array.isArray(vectors.sql_cases) && vectors.sql_cases.length > 0);

assertUniqueNames(vectors.config_cases, 'config_cases');
assertUniqueNames(vectors.format_cases, 'format_cases');
assertUniqueNames(vectors.sql_cases, 'sql_cases');

for (const testCase of vectors.config_cases) {
  assert(isPlainObject(testCase.env), testCase.name);
  assert(isPlainObject(testCase.properties), testCase.name);
  assert(isPlainObject(testCase.expected), testCase.name);
  assert(VALID_MODES.has(testCase.expected.propagation_mode), testCase.name);
  assert.equal(typeof testCase.expected.always_append_sql_comment, 'boolean', testCase.name);
  assert.equal(typeof testCase.expected.warn_once, 'boolean', testCase.name);
  assert.deepEqual(parseConfig(testCase.env, testCase.properties), testCase.expected, testCase.name);
}

for (const testCase of vectors.format_cases) {
  assert(isPlainObject(testCase.attributes), testCase.name);
  assert.equal(typeof testCase.expected_comment, 'string', testCase.name);
  assert.equal(
    formatComment(testCase.attributes, testCase.traceparent ?? null),
    testCase.expected_comment,
    testCase.name,
  );
}

for (const testCase of vectors.sql_cases) {
  assert(isPlainObject(testCase.config), testCase.name);
  assert(VALID_MODES.has(testCase.config.propagation_mode), testCase.name);
  assert.equal(typeof testCase.config.always_append_sql_comment, 'boolean', testCase.name);
  assert(isPlainObject(testCase.context), testCase.name);
  assert.equal(typeof testCase.context.supported, 'boolean', `${testCase.name}: context.supported must be boolean`);
  assert(
    testCase.context.span_kind === null || typeof testCase.context.span_kind === 'string',
    testCase.name,
  );
  assert(VALID_STATEMENTS.has(testCase.context.statement_type), testCase.name);
  assert(isPlainObject(testCase.context.attributes), testCase.name);
  assert.equal(typeof testCase.sql, 'string', testCase.name);
  assert.equal(typeof testCase.expected_sql, 'string', testCase.name);
  assert.equal(
    applyDbmComment(testCase.config, testCase.context, testCase.sql),
    testCase.expected_sql,
    testCase.name,
  );
}

// Non-ASCII whitespace is not trimmed and triggers invalid-value fallback with warn_once.
assert.deepEqual(
  parseConfig({ BEACON_DBM_PROPAGATION_MODE: '\u00a0service' }, {}),
  { propagation_mode: 'disabled', always_append_sql_comment: false, warn_once: true },
);

// Newline after a commented semicolon appends after the newline rather than inside the comment.
assert.equal(
  applyDbmComment(
    { propagation_mode: 'service', always_append_sql_comment: true },
    {
      supported: true,
      span_kind: 'CLIENT',
      statement_type: 'direct',
      attributes: { 'service.name': 'orders', 'db.system.name': 'postgresql' },
    },
    'SELECT 1 -- note;\n',
  ),
  "SELECT 1 -- note;\n/*db.system.name='postgresql',service.name='orders'*/",
);

// Unclosed delimiter skips append safely; dialect identifiers/dollar-quotes protect comment boundaries.
assert.equal(
  applyDbmComment(
    { propagation_mode: 'service', always_append_sql_comment: true },
    {
      supported: true,
      span_kind: 'CLIENT',
      statement_type: 'direct',
      attributes: { 'service.name': 'orders', 'db.system.name': 'postgresql' },
    },
    "SELECT 'unclosed",
  ),
  "SELECT 'unclosed",
);
assert.equal(
  applyDbmComment(
    { propagation_mode: 'service', always_append_sql_comment: true },
    {
      supported: true,
      span_kind: 'CLIENT',
      statement_type: 'direct',
      attributes: { 'service.name': 'orders', 'db.system.name': 'postgresql' },
    },
    'SELECT $$--$$ AS s;',
  ),
  "SELECT $$--$$ AS s /*db.system.name='postgresql',service.name='orders'*/;",
);
assert.equal(
  applyDbmComment(
    { propagation_mode: 'service', always_append_sql_comment: true },
    {
      supported: true,
      span_kind: 'CLIENT',
      statement_type: 'direct',
      attributes: { 'service.name': 'orders', 'db.system.name': 'microsoft.sql_server' },
    },
    "SELECT [it's] FROM t -- note;",
  ),
  "SELECT [it's] FROM t -- note;",
);

console.log(
  `PASS: DBM context propagation (${vectors.config_cases.length} config, `
  + `${vectors.format_cases.length} format, ${vectors.sql_cases.length} sql vectors).`,
);

// Check submission snapshots independently of the order of terminal signals.
const asyncVectors = json('test-vectors/trace-dbm-context-propagation-async.json');
assert.equal(asyncVectors.spec, vectors.spec);
assert.equal(typeof asyncVectors.sql, 'string');
assert(asyncVectors.scenarios.length > 0);
assertUniqueNames(asyncVectors.scenarios, 'async scenarios');
for (const { name, system, mode, operations, signals, expected_ends } of asyncVectors.scenarios) {
  assert(VALID_MODES.has(mode) && vectors.phase1_baseline_databases.includes(system), name);
  assert(operations.length > 0, name);
  const submitted = new Map();
  const pending = new Set();
  for (const op of operations) {
    const { id, api, boundary, client, expected_sql } = op;
    assert(typeof id === 'string' && id && !submitted.has(id), name);
    assert(['callback', 'promise'].includes(api), name);
    assert(['direct', 'prepare', 'reuse', 'unsafe'].includes(boundary), name);
    assert(client === null || isValidTraceparent(client), name);
    submitted.set(id, op);
    if (boundary !== 'reuse') pending.add(id);
    const context = {
      supported: boundary !== 'unsafe',
      statement_type: boundary === 'prepare' ? 'prepared' : 'direct',
      attributes: { 'db.system.name': system },
      span_kind: client === null ? null : 'CLIENT',
      traceparent: client,
    };
    const actual = boundary === 'reuse' ? null
      : applyDbmComment({ propagation_mode: mode }, context, asyncVectors.sql);
    assert.equal(actual, expected_sql, `${name}: ${id}`);
  }

  const ends = [];
  let prepared = false;
  for (const [id, outcome] of signals) {
    assert(submitted.has(id), name);
    const { api, client, boundary } = submitted.get(id);
    assert(['success', 'cancel', 'throw', api === 'callback' ? 'error' : 'reject'].includes(outcome), name);
    assert(boundary !== 'reuse' || prepared, name);
    if (!pending.delete(id)) continue;
    if (client !== null) ends.push([id, outcome]);
    if (boundary === 'prepare' && outcome === 'success' && !prepared) {
      prepared = true;
      for (const op of operations) {
        if (op.boundary === 'reuse') pending.add(op.id);
      }
    }
  }
  assert(prepared || !operations.some(op => op.boundary === 'reuse'), name);
  assert.equal(pending.size, 0, name);
  assert.deepEqual(ends, expected_ends, name);
}
console.log(`PASS: DBM asynchronous submission (${asyncVectors.scenarios.length} scenarios).`);
