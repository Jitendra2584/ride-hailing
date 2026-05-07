import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import Redis from 'ioredis';
import * as schema from './schema';

const REGIONS = ['mumbai-central', 'mumbai-western', 'delhi-ncr', 'bangalore-central', 'hyderabad-hitec'];

async function seed() {
  const client = postgres(process.env.DATABASE_URL!);
  const db = drizzle(client, { schema });
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

  console.log('Seeding database...');

  // Seed users
  const userValues = Array.from({ length: 100 }, (_, i) => ({
    name: `User ${i + 1}`,
    email: `user${i + 1}@example.com`,
    phone: `+91900000${String(i + 1).padStart(4, '0')}`,
  }));
  const users = await db.insert(schema.users).values(userValues).returning();
  console.log(`Seeded ${users.length} users`);

  // Seed drivers (first 50 users are also drivers)
  const driverValues = users.slice(0, 50).map((user, i) => ({
    userId: user.id,
    status: 'ONLINE' as const,
    region: REGIONS[i % REGIONS.length],
    rating: 4.0 + Math.random(),
  }));
  const drivers = await db.insert(schema.drivers).values(driverValues).returning();
  console.log(`Seeded ${drivers.length} drivers`);

  // Seed Redis
  console.log('Seeding Redis...');
  const pipeline = redis.pipeline();

  for (const driver of drivers) {
    const region = driver.region || REGIONS[0]!;
    const lat = 19.0 + Math.random() * 0.1;
    const lng = 72.8 + Math.random() * 0.1;
    const timestamp = Date.now() - Math.floor(Math.random() * 10000);

    // ZSET: region drivers scored by last-active timestamp
    pipeline.zadd(`region:${region}:drivers`, timestamp, driver.id);

    // HASH: driver location with TTL
    pipeline.hset(`driver:${driver.id}:location`, {
      lat: lat.toString(),
      lng: lng.toString(),
      region,
      timestamp: timestamp.toString(),
    });
    pipeline.expire(`driver:${driver.id}:location`, 30);

    // HASH: driver meta
    pipeline.hset(`driver:${driver.id}:meta`, { status: 'ONLINE', region });
  }

  // Surge multipliers
  for (const region of REGIONS) {
    const surge = (1.0 + Math.random() * 0.5).toFixed(1);
    pipeline.set(`surge:${region}`, surge);
  }

  await pipeline.exec();
  console.log('Redis seeded');

  await client.end();
  await redis.quit();
  console.log('Seed complete!');
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
