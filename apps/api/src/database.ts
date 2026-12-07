import { Injectable, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';

@Injectable()
export class Database implements OnApplicationShutdown {
  readonly pool: Pool;

  constructor() {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL is required');
    }

    this.pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 2000,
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
}

@Module({ providers: [Database], exports: [Database] })
export class DatabaseModule {}
