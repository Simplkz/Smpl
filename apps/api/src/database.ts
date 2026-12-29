import { Injectable, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';

@Injectable()
export class Database implements OnApplicationShutdown {
  readonly pool: Pool;

  constructor() {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL is required');
    }

    this.pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: Number(process.env.DATABASE_CONNECT_TIMEOUT_MS || 2000),
      // TAP-167: a new connection plans every function anew, which a small database feels.
      max: Number(process.env.DATABASE_POOL_MAX || 10),
      idleTimeoutMillis: Number(process.env.DATABASE_IDLE_TIMEOUT_MS || 10000),
      query_timeout: 2000,
      options: '-c statement_timeout=2000',
    });
    this.pool.on('error', () => Logger.error('Idle PostgreSQL connection failed', 'Database'));
  }

  async assertRuntimeRole() {
    const result = await this.pool.query(
      `SELECT 1 FROM pg_roles
       WHERE rolname = current_user AND rolname = 'smpl_app'
         AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)`,
    );
    if (result.rowCount !== 1) {
      throw new Error('DATABASE_URL must use the restricted smpl_app role');
    }
  }

  async onApplicationShutdown() {
    await this.pool.end();
  }

  async withCompanyContext<T>(
    userId: string, companyId: string, operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    let discardClient = false;
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)",
        [userId, companyId],
      );
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discardClient = true;
      }
      throw error;
    } finally {
      client.release(discardClient);
    }
  }
}

@Module({ providers: [Database], exports: [Database] })
export class DatabaseModule {}
