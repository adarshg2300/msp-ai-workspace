#!/usr/bin/env node
/**
 * MSP AI WORKSPACE — Zero-dependency PostgreSQL Migration & Seed Runner
 *
 * Usage:
 *   DATABASE_URL=postgresql://... node scripts/migrate.mjs
 *   DATABASE_URL=postgresql://... node scripts/migrate.mjs --seed
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// Load .env manually if DATABASE_URL isn't already exported in shell
if (!process.env.DATABASE_URL) {
  for (const envPath of [path.join(rootDir, '.env'), path.resolve(rootDir, '..', '.env')]) {
    if (!fs.existsSync(envPath)) continue;
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (!process.env[key]) process.env[key] = value;
    }
  }
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('❌ DATABASE_URL is not set. Copy .env.example to .env or export DATABASE_URL.');
  process.exit(1);
}

const useSsl =
  process.env.PGSSLMODE === 'require' ||
  connectionString.includes('sslmode=require') ||
  connectionString.includes('neon.tech') ||
  connectionString.includes('supabase');

const client = new pg.Client({
  connectionString,
  ssl: useSsl ? { rejectUnauthorized: false } : undefined,
});

async function main() {
  const runSeed = process.argv.includes('--seed');
  await client.connect();
  console.log('✅ Connected to PostgreSQL');

  const migrationsDir = path.join(rootDir, 'db', 'migrations');
  const migrationFiles = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of migrationFiles) {
    const version = file.replace(/\.sql$/, '');
    let alreadyApplied = false;
    try {
      const check = await client.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        [version]
      );
      alreadyApplied = check.rows.length > 0;
    } catch {
      // schema_migrations table doesn't exist yet on first run
      alreadyApplied = false;
    }

    if (alreadyApplied) {
      console.log(`⏭️  Skipping already-applied migration: ${file}`);
      continue;
    }

    console.log(`🚀 Applying migration: ${file}`);
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    await client.query(sql);
    console.log(`✅ Applied: ${file}`);
  }

  if (runSeed) {
    const seedDir = path.join(rootDir, 'db', 'seed');
    const seedFiles = fs
      .readdirSync(seedDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of seedFiles) {
      console.log(`🌱 Running seed: ${file}`);
      const sql = fs.readFileSync(path.join(seedDir, file), 'utf8');
      await client.query(sql);
      console.log(`✅ Seeded: ${file}`);
    }
  }

  const tables = await client.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`
  );
  console.log(`\n📦 Active PostgreSQL tables (${tables.rows.length}):`);
  console.log('   ' + tables.rows.map((r) => r.tablename).join(', '));
  await client.end();
}

main().catch(async (err) => {
  console.error('❌ Migration failed:', err.message);
  await client.end().catch(() => {});
  process.exit(1);
});
