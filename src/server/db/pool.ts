import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';

declare global {
  // eslint-disable-next-line no-var
  var __mspPgPool: Pool | undefined;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0);
}

function shouldUseSsl(connectionString: string): boolean {
  if (process.env.PGSSLMODE === 'disable') return false;
  if (process.env.PGSSLMODE === 'require') return true;
  return (
    connectionString.includes('sslmode=require') ||
    connectionString.includes('neon.tech') ||
    connectionString.includes('supabase.co') ||
    connectionString.includes('supabase.com')
  );
}

export function getPool(): Pool | null {
  if (!isDatabaseConfigured()) {
    return null;
  }

  if (!globalThis.__mspPgPool) {
    const connectionString = process.env.DATABASE_URL!.trim();
    const useSsl = shouldUseSsl(connectionString);

    globalThis.__mspPgPool = new Pool({
      connectionString,
      // Optimized for free-tier Postgres (Neon/Supabase/Alpine Docker) without exhausting max_connections
      max: Number(process.env.PG_POOL_MAX || 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
      ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    });

    globalThis.__mspPgPool.on('error', (err) => {
      console.error('[msp-db] Unexpected idle PostgreSQL client error:', err.message);
    });
  }

  return globalThis.__mspPgPool;
}

export async function dbQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<QueryResult<T>> {
  const pool = getPool();
  if (!pool) {
    throw new Error('DATABASE_URL is not configured');
  }
  return pool.query<T>(text, params);
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const pool = getPool();
  if (!pool) {
    throw new Error('DATABASE_URL is not configured');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export interface DbHealthStatus {
  mode: 'postgresql' | 'memory-fallback';
  connected: boolean;
  latencyMs: number | null;
  error?: string;
}

export async function checkDatabaseHealth(): Promise<DbHealthStatus> {
  const pool = getPool();
  if (!pool) {
    return {
      mode: 'memory-fallback',
      connected: false,
      latencyMs: null,
    };
  }

  const started = Date.now();
  try {
    await pool.query('SELECT 1 AS ok');
    return {
      mode: 'postgresql',
      connected: true,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    return {
      mode: 'postgresql',
      connected: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : 'Database connection failed',
    };
  }
}
