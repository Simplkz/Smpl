import 'reflect-metadata';
import {
  ConsoleLogger, Controller, Get, Logger, Module, ServiceUnavailableException,
} from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { AuthModule } from './auth/auth.module';
import { CompaniesModule } from './companies/companies.module';
import { Database, DatabaseModule } from './database';
import { RequestOriginGuard } from './request-origin.guard';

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
        'SELECT version FROM smpl_schema_migrations WHERE version = ANY($1::text[])',
        [['001_initial.sql', '002_identity.sql', '003_companies.sql']],
      );
      if (result.rowCount === 3) {
        return { status: 'ready' };
      }
    } catch {
      Logger.warn('PostgreSQL readiness check failed', 'Health');
    }

    throw new ServiceUnavailableException('Database is unavailable or requires migration');
  }
}

@Module({
  imports: [DatabaseModule, AuthModule, CompaniesModule],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: RequestOriginGuard }],
})
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    logger: new ConsoleLogger({ json: true }),
  });
  try {
    await app.get(Database).assertRuntimeRole();
    app.enableShutdownHooks();
    await app.listen(Number(process.env.PORT ?? 3001), process.env.HOST ?? '127.0.0.1');
  } catch {
    Logger.error('API startup failed: check the database role, connection, and listen address', 'Bootstrap');
    await app.close();
    process.exitCode = 1;
  }
}

void bootstrap();
