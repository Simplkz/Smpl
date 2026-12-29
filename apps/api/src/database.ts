import { ArgumentsHost, Catch, Injectable, Logger, Module, OnApplicationShutdown, ServiceUnavailableException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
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
      // TAP-178: one trip to the database instead of two, this stands before every question of a cabinet.
      await client.query(`BEGIN; SELECT set_config('smpl.user_id', ${client.escapeLiteral(userId)}, true), set_config('smpl.company_id', ${client.escapeLiteral(companyId)}, true)`);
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

/** TAP-178: every connection is busy. That is "come back in a second", not a mistake of the server; the interface asks once more. */
@Catch()
export class BusyFilter extends BaseExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    if (!(error instanceof Error) || error.message !== 'timeout exceeded when trying to connect') return super.catch(error, host);
    Logger.warn('All database connections are busy', 'Database');
    host.switchToHttp().getResponse<{ setHeader(name: string, value: string): void }>().setHeader('Retry-After', '1');
    return super.catch(new ServiceUnavailableException({ message: 'BUSY', statusCode: 503 }), host);
  }
}

@Module({ providers: [Database], exports: [Database] })
export class DatabaseModule {}
