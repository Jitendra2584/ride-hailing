import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

const poolSize = parseInt(process.env.DATABASE_POOL_SIZE ?? '10', 10);

const client = postgres(process.env.DATABASE_URL ?? '', {
  max: poolSize,
  idle_timeout: 60,
  connect_timeout: 60,
});

export const db = drizzle(client, { schema });

export * from './schema';
