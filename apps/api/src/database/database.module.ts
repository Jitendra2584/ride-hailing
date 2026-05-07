import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '@repo/database';

export const DATABASE = 'DATABASE';
export const DATABASE_READ = 'DATABASE_READ';

@Global()
@Module({
  providers: [
    {
      provide: DATABASE,
      useFactory: (config: ConfigService) => {
        const client = postgres(config.get<string>('database.url')!, {
          max: config.get<number>('database.poolSize', 10),
          idle_timeout: 30,
          connect_timeout: 10,
        });
        return drizzle(client, { schema });
      },
      inject: [ConfigService],
    },
    {
      provide: DATABASE_READ,
      useFactory: (config: ConfigService) => {
        const client = postgres(config.get<string>('database.readUrl')!, {
          max: config.get<number>('database.poolSize', 10),
          idle_timeout: 30,
          connect_timeout: 10,
          
        });
        return drizzle(client, { schema });
      },
      inject: [ConfigService],
    },
  ],
  exports: [DATABASE, DATABASE_READ],
})
export class DatabaseModule {}
