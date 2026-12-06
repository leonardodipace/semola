import { mightThrow, mightThrowSync } from "../errors/index.js";
import { toSqlClient } from "../orm/client/index.js";
import type {
  OrmClientInput,
  SqlClient,
  SqlExecutor,
  SqlRow,
  SqlTransaction,
} from "../orm/client/types.js";
import { WorkflowStoreError } from "./errors.js";
import { optionalTimestamp } from "./json.js";
import { createWorkflowStore } from "./store.js";
import type {
  StoreCommitInput,
  WorkflowListItem,
  WorkflowListOptions,
  WorkflowMeta,
  WorkflowStatus,
  WorkflowStoreSpec,
} from "./types.js";

const EXECUTIONS = "semola_workflow_executions";
const HISTORY = "semola_workflow_history";
const MIGRATIONS = "semola_workflow_migrations";

// Each entry is one schema version, applied in order and never edited.
export const SCHEMA_MIGRATIONS = [
  [
    `CREATE TABLE ${EXECUTIONS} (
      workflow_name text NOT NULL,
      execution_id text NOT NULL,
      status text NOT NULL,
      partition_key text NOT NULL,
      created_at bigint NOT NULL,
      due_at bigint,
      expires_at bigint,
      data jsonb NOT NULL,
      PRIMARY KEY (workflow_name, execution_id)
    )`,
    `CREATE INDEX ${EXECUTIONS}_due_idx ON ${EXECUTIONS} (workflow_name, due_at) WHERE due_at IS NOT NULL`,
    `CREATE INDEX ${EXECUTIONS}_expires_idx ON ${EXECUTIONS} (workflow_name, expires_at) WHERE expires_at IS NOT NULL`,
    `CREATE INDEX ${EXECUTIONS}_name_status_idx ON ${EXECUTIONS} (workflow_name, status, created_at)`,
    `CREATE INDEX ${EXECUTIONS}_status_idx ON ${EXECUTIONS} (status, created_at)`,
    `CREATE INDEX ${EXECUTIONS}_partition_idx ON ${EXECUTIONS} (partition_key, created_at)`,
    `CREATE INDEX ${EXECUTIONS}_created_idx ON ${EXECUTIONS} (created_at)`,
    `CREATE TABLE ${HISTORY} (
      workflow_name text NOT NULL,
      execution_id text NOT NULL,
      seq bigint GENERATED ALWAYS AS IDENTITY,
      event text NOT NULL,
      PRIMARY KEY (workflow_name, execution_id, seq),
      FOREIGN KEY (workflow_name, execution_id)
        REFERENCES ${EXECUTIONS} (workflow_name, execution_id) ON DELETE CASCADE
    )`,
  ],
];

// Leases and retention use the database clock, like Redis key TTLs.
const DB_NOW = "(extract(epoch from clock_timestamp()) * 1000)::bigint";

// An execution past its retention reads as gone until a purge deletes it.
const LIVE = `(expires_at IS NULL OR expires_at > ${DB_NOW})`;

const PK = "workflow_name = $1 AND execution_id = $2";

const LEASE_HELD = `data->>'leaseToken' = $3 AND (data->>'leaseExpiresAt')::bigint > ${DB_NOW}`;

// Engine state kept in `data` beside the meta fields, never returned as meta.
const ENGINE_KEYS =
  "'{leaseToken,leaseExpiresAt,slotKey,slotExpiresAt,terminalAt}'::text[]";

const CANCEL_IGNORED =
  "status IN ('completed', 'failed', 'cancelled', 'compensating')";

const readSchemaVersion = async (sql: SqlExecutor) => {
  const [error, rows] = await mightThrow(
    sql.unsafe(`SELECT max(version) AS version FROM ${MIGRATIONS}`),
  );

  if (error) return 0;

  return Number(rows[0]?.version ?? 0);
};

const migrate = async (sql: SqlClient) => {
  const version = await readSchemaVersion(sql);

  if (version >= SCHEMA_MIGRATIONS.length) return;

  await sql.begin(async (tx) => {
    await tx.unsafe(
      `SELECT count(*) FROM (SELECT pg_advisory_xact_lock(hashtext('${MIGRATIONS}'))) AS locked`,
    );
    await tx.unsafe(
      `CREATE TABLE IF NOT EXISTS ${MIGRATIONS} (version integer PRIMARY KEY)`,
    );

    const applied = await readSchemaVersion(tx);

    for (const [index, statements] of SCHEMA_MIGRATIONS.entries()) {
      const version = index + 1;

      if (version <= applied) continue;

      for (const statement of statements) await tx.unsafe(statement);

      await tx.unsafe(`INSERT INTO ${MIGRATIONS} (version) VALUES ($1)`, [
        version,
      ]);
    }
  });
};

const text = (value: unknown) => {
  if (value === null) return "";
  if (value === undefined) return "";

  return String(value);
};

const toMeta = (row: SqlRow) => {
  const data = JSON.parse(String(row.data)) as Partial<WorkflowMeta>;

  return {
    ...data,
    name: String(row.workflow_name),
    status: String(row.status),
    partitionKey: String(row.partition_key),
    createdAt: String(row.created_at),
  } as WorkflowMeta;
};

// jsonb rejects NUL and lone surrogates, which an error message may carry.
const toJsonb = (data: object) =>
  JSON.stringify(data, (_key, value) => {
    if (typeof value !== "string") return value;

    return value.replaceAll("\u0000", "\uFFFD").toWellFormed();
  });

// Meta fields without a column of their own live in `data`.
const dataFields = (fields: Partial<WorkflowMeta>) => {
  const { name, status, partitionKey, createdAt, ...data } = fields;

  return data;
};

const listPostgresWorkflows = async (
  sql: SqlClient,
  options: WorkflowListOptions,
) => {
  const params: unknown[] = [];
  const where = [LIVE];
  const param = (value: unknown) => {
    params.push(value);

    return `$${params.length}`;
  };
  const oneOf = (column: string, value: string | string[] | undefined) => {
    if (value === undefined) return;

    const values = [value].flat();

    if (values.length === 0) {
      where.push("FALSE");
      return;
    }

    where.push(`${column} IN (${values.map(param).join(", ")})`);
  };

  oneOf("workflow_name", options.name);
  oneOf("status", options.status);
  oneOf("partition_key", options.partitionKey);

  if (options.createdAfter !== undefined) {
    where.push(`created_at > ${param(options.createdAfter)}::bigint`);
  }

  if (options.createdBefore !== undefined) {
    where.push(`created_at < ${param(options.createdBefore)}::bigint`);
  }

  let limit = "";

  if (options.limit !== undefined) {
    limit = `LIMIT ${param(options.limit)}::bigint`;
  }

  const rows = await sql.unsafe(
    `SELECT execution_id, workflow_name, status, created_at,
      data->>'updatedAt' AS updated_at,
      data->>'completedAt' AS completed_at,
      data->>'failedAt' AS failed_at,
      data->>'cancelledAt' AS cancelled_at
    FROM ${EXECUTIONS}
    WHERE ${where.join(" AND ")}
    ORDER BY created_at DESC, execution_id DESC
    ${limit}`,
    params,
  );

  return rows.map(
    (row): WorkflowListItem => ({
      id: String(row.execution_id),
      name: String(row.workflow_name),
      status: String(row.status) as WorkflowStatus,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      completedAt: optionalTimestamp(text(row.completed_at)),
      failedAt: optionalTimestamp(text(row.failed_at)),
      cancelledAt: optionalTimestamp(text(row.cancelled_at)),
    }),
  );
};

const appendHistory = async (
  tx: SqlTransaction,
  name: string,
  executionId: string,
  payloads: string[],
) => {
  if (payloads.length === 0) return;

  const rows = payloads.map((_, index) => `($1, $2, $${index + 3})`);

  await tx.unsafe(
    `INSERT INTO ${HISTORY} (workflow_name, execution_id, event) VALUES ${rows.join(", ")}`,
    [name, executionId, ...payloads],
  );
};

const commitUpdate = (name: string, input: StoreCommitInput) => {
  const { executionId, leaseToken, fields = {} } = input;
  const { retention, dueAt, capacityKey, slotTtlMs } = input;
  const data: Record<string, unknown> = dataFields(fields);
  const params: unknown[] = [
    name,
    executionId,
    leaseToken,
    fields.status ?? null,
  ];
  const param = (value: unknown) => {
    params.push(value);

    return `$${params.length}`;
  };

  let dataExpression = "data";
  let dueExpression = "due_at";
  let expiresExpression = "expires_at";

  // bigint columns take whole ms; sleep() and backoff may be fractional.
  if (dueAt !== undefined) {
    dueExpression = `CASE WHEN due_at IS NULL THEN NULL ELSE ${param(Math.ceil(dueAt))}::bigint END`;

    if (slotTtlMs !== undefined) {
      dataExpression = `data || CASE WHEN data->>'slotKey' = ${param(capacityKey)} THEN jsonb_build_object('slotExpiresAt', ${param(Math.ceil(dueAt + slotTtlMs))}::bigint) ELSE '{}'::jsonb END`;
    }
  }

  if (retention) {
    dueExpression = "NULL";
    dataExpression = "data - 'slotKey' - 'slotExpiresAt'";

    if (retention.ttlMs !== undefined) {
      expiresExpression = `${DB_NOW} + ${param(retention.ttlMs)}::bigint`;
    }

    if (retention.trackedAt !== undefined) {
      data.terminalAt = retention.trackedAt;
    }
  }

  const statement = `
    UPDATE ${EXECUTIONS} SET
      status = COALESCE($4, status),
      due_at = ${dueExpression},
      expires_at = ${expiresExpression},
      data = (${dataExpression}) || ${param(toJsonb(data))}::text::jsonb
    WHERE ${PK} AND ${LEASE_HELD}
    RETURNING data->>'cancelRequestedAt' AS cancel_requested_at
  `;

  return { statement, params };
};

export const POSTGRES_STORE_SPEC: WorkflowStoreSpec<SqlClient> = {
  prepare: migrate,
  supportsTransactions: true,

  commit: async ({ client, name }, input) => {
    const { executionId, payloads, retention } = input;
    const update = commitUpdate(name, input);

    const [row] = await client.begin(async (tx) => {
      const updated = await tx.unsafe(update.statement, update.params);

      if (updated.length === 0) return updated;

      await appendHistory(tx, name, executionId, payloads);

      // Also deletes this execution when retentionTTL is 0.
      if (retention) {
        await tx.unsafe(
          `DELETE FROM ${EXECUTIONS} WHERE workflow_name = $1 AND expires_at <= ${DB_NOW}`,
          [name],
        );
      }

      return updated;
    });

    if (!row) return { committed: false };

    return {
      committed: true,
      cancelRequested: Boolean(row.cancel_requested_at),
    };
  },

  requestCancel: async ({ client, name }, executionId) => {
    const now = Date.now();

    const [row] = await client.unsafe(
      `UPDATE ${EXECUTIONS} SET
        data = CASE
          WHEN ${CANCEL_IGNORED} THEN data
          WHEN COALESCE(data->>'cancelRequestedAt', '') <> '' THEN data
          ELSE data || jsonb_build_object('cancelRequestedAt', $3::text)
        END,
        due_at = CASE
          WHEN ${CANCEL_IGNORED} THEN due_at
          WHEN due_at IS NULL THEN NULL
          ELSE LEAST(due_at, $4::bigint)
        END
      WHERE ${PK} AND ${LIVE}
      RETURNING
        status,
        NOT (${CANCEL_IGNORED}) AS accepted,
        data->>'updatedAt' AS updated_at,
        data->>'cancelledAt' AS cancelled_at,
        created_at`,
      [name, executionId, String(now), now],
    );

    if (!row) return null;

    return {
      accepted: Boolean(row.accepted),
      status: String(row.status) as WorkflowStatus,
      updatedAt: text(row.updated_at),
      cancelledAt: text(row.cancelled_at),
      createdAt: text(row.created_at),
    };
  },

  loadHistory: async ({ client, name }, executionId) => {
    const rows = await client.unsafe(
      `SELECT event FROM ${HISTORY}
      WHERE ${PK} AND EXISTS (SELECT 1 FROM ${EXECUTIONS} WHERE ${PK} AND ${LIVE})
      ORDER BY seq`,
      [name, executionId],
    );

    return rows.map((row) => String(row.event));
  },

  // One statement, so a duplicate id does not abort a caller's transaction.
  createExecution: async (
    { client, name },
    executionId,
    fields,
    started,
    transaction,
  ) => {
    const executor = transaction ?? client;

    const rows = await executor.unsafe(
      `WITH created AS (
        INSERT INTO ${EXECUTIONS}
          (workflow_name, execution_id, status, partition_key, created_at, due_at, data)
        VALUES ($1, $2, $3, $4, $5::bigint, $6::bigint, $7::text::jsonb)
        ON CONFLICT (workflow_name, execution_id) DO UPDATE SET
          status = EXCLUDED.status,
          partition_key = EXCLUDED.partition_key,
          created_at = EXCLUDED.created_at,
          due_at = EXCLUDED.due_at,
          expires_at = NULL,
          data = EXCLUDED.data
        WHERE ${EXECUTIONS}.expires_at <= ${DB_NOW}
        RETURNING execution_id
      ), cleared AS (
        DELETE FROM ${HISTORY}
        WHERE workflow_name = $1
          AND execution_id IN (SELECT execution_id FROM created)
      )
      INSERT INTO ${HISTORY} (workflow_name, execution_id, event)
      SELECT $1, execution_id, $8::text FROM created
      RETURNING seq`,
      [
        name,
        executionId,
        fields.status,
        fields.partitionKey,
        fields.createdAt,
        Date.now(),
        toJsonb(dataFields(fields)),
        started,
      ],
    );

    return rows.length === 1;
  },

  getMeta: async ({ client, name }, executionId) => {
    const [row] = await client.unsafe(
      `SELECT workflow_name, status, partition_key, created_at,
        (data - ${ENGINE_KEYS})::text AS data
      FROM ${EXECUTIONS} WHERE ${PK} AND ${LIVE}`,
      [name, executionId],
    );

    if (!row) return null;

    return toMeta(row);
  },

  // Pushing due_at out is the visibility timeout for a worker that dies.
  claimDue: async ({ client, name }, token, ttlMs) => {
    const [row] = await client.unsafe(
      `UPDATE ${EXECUTIONS} SET
        due_at = $2::bigint + $3::bigint,
        data = data || jsonb_build_object(
          'leaseToken', $4::text,
          'leaseExpiresAt', ${DB_NOW} + $3::bigint
        )
      WHERE (workflow_name, execution_id) = (
        SELECT workflow_name, execution_id FROM ${EXECUTIONS}
        WHERE workflow_name = $1
          AND due_at <= $2::bigint
          AND COALESCE((data->>'leaseExpiresAt')::bigint, 0) <= ${DB_NOW}
        ORDER BY due_at
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING execution_id`,
      [name, Date.now(), ttlMs, token],
    );

    if (!row) return null;

    return String(row.execution_id);
  },

  // GREATEST keeps a slot a wait's commit pushed past this heartbeat.
  extendLease: async ({ client, name }, input) => {
    const { executionId, token, ttlMs, capacityKey } = input;

    const rows = await client.unsafe(
      `UPDATE ${EXECUTIONS} SET
        due_at = CASE WHEN due_at IS NULL THEN NULL ELSE $5::bigint END,
        data = data
          || jsonb_build_object('leaseExpiresAt', ${DB_NOW} + $4::bigint)
          || CASE WHEN data->>'slotKey' = $6
            THEN jsonb_build_object('slotExpiresAt', GREATEST((data->>'slotExpiresAt')::bigint, $5::bigint))
            ELSE '{}'::jsonb
          END
      WHERE ${PK} AND ${LEASE_HELD}
      RETURNING 1`,
      [name, executionId, token, ttlMs, Date.now() + ttlMs, capacityKey],
    );

    return rows.length === 1;
  },

  // LEAST keeps a due time a cancel lowered after the last commit.
  releaseLease: async ({ client, name }, input) => {
    const { executionId, token, ttlMs, capacityKey, dueAt } = input;

    await client.unsafe(
      `UPDATE ${EXECUTIONS} SET
        due_at = CASE WHEN due_at IS NULL THEN NULL ELSE LEAST(due_at, $4::bigint) END,
        data = (data - 'leaseToken' - 'leaseExpiresAt')
          || CASE WHEN data->>'slotKey' = $5
            THEN jsonb_build_object('slotExpiresAt', $6::bigint)
            ELSE '{}'::jsonb
          END
      WHERE ${PK} AND ${LEASE_HELD}`,
      [
        name,
        executionId,
        token,
        Math.ceil(dueAt),
        capacityKey,
        Math.ceil(dueAt + ttlMs),
      ],
    );
  },

  // The advisory lock serializes count-then-take per capacity key.
  acquireCapacity: async (
    { client, name },
    capacityKey,
    executionId,
    limit,
    ttlMs,
  ) => {
    const now = Date.now();

    const rows = await client.begin(async (tx) => {
      await tx.unsafe(
        "SELECT count(*) FROM (SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))) AS locked",
        [name, capacityKey],
      );

      return tx.unsafe(
        `UPDATE ${EXECUTIONS} SET
          data = data || jsonb_build_object('slotKey', $3::text, 'slotExpiresAt', $6::bigint)
        WHERE ${PK} AND (
          (data->>'slotKey' = $3 AND (data->>'slotExpiresAt')::bigint > $5::bigint)
          OR (
            SELECT count(*) FROM ${EXECUTIONS}
            WHERE workflow_name = $1
              AND due_at IS NOT NULL
              AND data->>'slotKey' = $3
              AND (data->>'slotExpiresAt')::bigint > $5::bigint
          ) < $4::bigint
        )
        RETURNING 1`,
        [name, executionId, capacityKey, limit, now, now + ttlMs],
      );
    });

    return rows.length === 1;
  },

  resumeExecution: ({ client, name }, executionId, resumed, now) =>
    client.begin(async (tx) => {
      const [row] = await tx.unsafe(
        `SELECT status, data->>'unwoundAt' AS unwound_at
        FROM ${EXECUTIONS} WHERE ${PK} AND ${LIVE} FOR UPDATE`,
        [name, executionId],
      );

      if (!row) return null;
      if (row.unwound_at) return "unwound";
      if (row.status !== "failed") return String(row.status);

      await tx.unsafe(
        `UPDATE ${EXECUTIONS} SET
          status = 'pending',
          due_at = $3::bigint,
          expires_at = NULL,
          data = (data - 'terminalAt') || jsonb_build_object(
            'error', '',
            'errorName', '',
            'failedAt', '',
            'cancelRequestedAt', '',
            'updatedAt', $4::text
          )
        WHERE ${PK}`,
        [name, executionId, now, String(now)],
      );

      await appendHistory(tx, name, executionId, [resumed]);

      return "resumed";
    }),

  // The outer terminalAt check skips an execution resumed meanwhile.
  trimTerminal: async ({ client, name }, max) => {
    await client.unsafe(
      `DELETE FROM ${EXECUTIONS}
      WHERE data->>'terminalAt' IS NOT NULL
        AND (workflow_name, execution_id) IN (
          SELECT workflow_name, execution_id FROM ${EXECUTIONS}
          WHERE workflow_name = $1 AND data->>'terminalAt' IS NOT NULL
          ORDER BY (data->>'terminalAt')::bigint DESC, execution_id DESC
          OFFSET $2::bigint
        )`,
      [name, max],
    );
  },

  list: listPostgresWorkflows,
};

export const postgresStore = (client: OrmClientInput) => {
  const [clientError, sql] = mightThrowSync(() => toSqlClient(client));

  if (clientError) {
    throw new WorkflowStoreError(
      "postgresStore needs Bun.SQL, or a client wrapped with fromPg or fromPostgresJs from semola/orm",
    );
  }

  if (sql.adapter !== "postgres") {
    throw new WorkflowStoreError(
      `postgresStore needs a Postgres client, got ${sql.adapter}`,
    );
  }

  return createWorkflowStore(POSTGRES_STORE_SPEC, sql);
};
