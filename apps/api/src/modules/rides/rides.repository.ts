import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { rides } from '@repo/database';

const DATABASE = 'DATABASE';
const DATABASE_READ = 'DATABASE_READ';

@Injectable()
export class RidesRepository {
  constructor(
    @Inject(DATABASE) private readonly db: any,
    @Inject(DATABASE_READ) private readonly dbRead: any,
  ) {}

  async create(data: {
    riderId: string;
    region: string;
    surgeMultiplier: string;
    estimatedFare: string;
    pickupLat: string;
    pickupLng: string;
    dropoffLat: string;
    dropoffLng: string;
  }) {
    const [ride] = await this.db.insert(rides).values(data).returning();
    return ride;
  }

  async findById(id: string) {
    const [ride] = await this.dbRead.select().from(rides).where(eq(rides.id, id)).limit(1);
    return ride || null;
  }

  async updateStatus(id: string, status: string, extra?: Record<string, any>) {
    await this.db
      .update(rides)
      .set({ status, updatedAt: new Date(), ...extra })
      .where(eq(rides.id, id));
  }
}
