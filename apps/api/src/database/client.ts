import pg from 'pg'
import type { AppConfig } from '../config.js'

const { Pool } = pg

export type DatabaseClient = pg.PoolClient
export type QueryResultRow = pg.QueryResultRow
export type AccessContext = {
  organizationId: string
  userId: string
  portfolioScope: string[]
}

export class Database {
  readonly pool: pg.Pool

  constructor(config: AppConfig) {
    this.pool = new Pool({
      connectionString: config.DATABASE_URL,
      max: config.DATABASE_POOL_MAX,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 15_000,
      application_name: 'madar-api',
      ssl: config.DATABASE_SSL ? { rejectUnauthorized: true } : undefined,
    })
  }

  private async withContext<T>(organizationId: string, actorId: string, portfolioScope: readonly string[], operation: (client: DatabaseClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.organization_id', $1, true), set_config('app.actor_id', $2, true), set_config('app.portfolio_scope', $3, true)", [
        organizationId,
        actorId,
        `{${portfolioScope.join(',')}}`,
      ])
      const result = await operation(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async withTenant<T>(organizationId: string, actorId: string, operation: (client: DatabaseClient) => Promise<T>): Promise<T> {
    return this.withContext(organizationId, actorId, [], operation)
  }

  async withAccess<T>(context: AccessContext, operation: (client: DatabaseClient) => Promise<T>): Promise<T> {
    return this.withContext(context.organizationId, context.userId, context.portfolioScope, operation)
  }

  async publicQuery<T extends QueryResultRow>(text: string, values: unknown[] = []): Promise<pg.QueryResult<T>> {
    return this.pool.query<T>(text, values)
  }

  async ready(): Promise<boolean> {
    const result = await this.pool.query<{ ready: number }>('SELECT 1 AS ready')
    return result.rows[0]?.ready === 1
  }

  async close(): Promise<void> {
    await this.pool.end()
  }
}
