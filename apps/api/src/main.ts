import 'reflect-metadata';
import {
  ConsoleLogger, Controller, Get, Injectable, Logger, Module,
  OnApplicationShutdown, ServiceUnavailableException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';

@Injectable()
class Database implements OnApplicationShutdown {
  readonly pool: Pool;

  constructor() {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL is required');
    }

    this.pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 2000,
      query_timeout: 2000,
    });
    this.pool.on('error', () => Logger.error('Idle PostgreSQL connection failed', 'Database'));
  }

  async onApplicationShutdown() {
    await this.pool.end();
  }
}

@Controller('health')
class HealthController {
  constructor(private readonly database: Database) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    try {
      const result = await this.database.pool.query(
        'SELECT version FROM smpl_schema_migrations WHERE version = $1',
        ['001_initial.sql'],
      );
      if (result.rowCount === 1) {
        return { status: 'ready' };
      }
    } catch {
      Logger.warn('PostgreSQL readiness check failed', 'Health');
    }

    throw new ServiceUnavailableException('Database is unavailable or requires migration');
  }
}

@Module({ controllers: [HealthController], providers: [Database] })
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    logger: new ConsoleLogger({ json: true }),
  });
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3001), process.env.HOST ?? '127.0.0.1');
}

void bootstrap();
