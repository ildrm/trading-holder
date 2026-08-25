import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import pg from 'pg'
import { loadConfig } from '../config.js'

const { Client } = pg

async function ensureApplicationRole(client: pg.Client, role: string, password?: string): Promise<void> {
  if (!password) return
  if (!/^[a-z_][a-z0-9_]*$/.test(role)) throw new Error('DATABASE_APP_USER contains invalid characters')

  const statement = await client.query<{ sql: string }>(
    `SELECT CASE
       WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1::text)
       THEN format('ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT', $1::text, $2::text)
       ELSE format('CREATE ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT', $1::text, $2::text)
     END AS sql`,
    [role, password],
  )
  await client.query(statement.rows[0]!.sql)
  const grants = await client.query<{ sql: string }>(
    "SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), $1::text) AS sql",
    [role],
  )
  await client.query(grants.rows[0]!.sql)
  await client.query(`GRANT USAGE ON SCHEMA public, app TO ${role}`)
  await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`)
  await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`)
  await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role}`)
  await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${role}`)
}

async function migrate(): Promise<void> {
  const config = loadConfig()
  if (!config.DATABASE_ADMIN_URL) throw new Error('DATABASE_ADMIN_URL is required for migrations')

  const client = new Client({
    connectionString: config.DATABASE_ADMIN_URL,
    ssl: config.DATABASE_SSL ? { rejectUnauthorized: true } : undefined,
    application_name: 'madar-migrator',
  })
  await client.connect()

  try {
    await client.query('SELECT pg_advisory_lock(641_220_261)')
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `)

    const migrationsDirectory = resolve('database/migrations')
    const files = (await readdir(migrationsDirectory)).filter((file) => file.endsWith('.sql')).sort()
    for (const file of files) {
      const sql = await readFile(resolve(migrationsDirectory, file), 'utf8')
      const checksum = createHash('sha256').update(sql).digest('hex')
      const existing = await client.query<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE name = $1', [file])
      if (existing.rowCount) {
        if (existing.rows[0]!.checksum !== checksum) throw new Error(`Applied migration ${file} has changed`)
        continue
      }

      await client.query('BEGIN')
      try {
        await client.query(sql)
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [file, checksum])
        await client.query('COMMIT')
        process.stdout.write(`Applied ${file}\n`)
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
    }

    await ensureApplicationRole(client, config.DATABASE_APP_USER, config.DATABASE_APP_PASSWORD)
  } finally {
    await client.query('SELECT pg_advisory_unlock(641_220_261)').catch(() => undefined)
    await client.end()
  }
}

migrate().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`)
  process.exitCode = 1
})
