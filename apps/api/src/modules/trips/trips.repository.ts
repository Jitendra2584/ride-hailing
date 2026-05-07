import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { trips } from '@repo/database';

const DATABASE = 'DATABASE';

@Injectable()
export class TripsRepository {
  constructor(@Inject(DATABASE) private readonly db: any) {}

  async create(data: { rideId: string }) {
    const [trip] = await this.db.insert(trips).values(data).returning();
    return trip;
  }

  async findById(id: string) {
    const [trip] = await this.db.select().from(trips).where(eq(trips.id, id)).limit(1);
    return trip || null;
  }

  async updateStatus(id: string, status: string, extra?: Record<string, any>) {
    await this.db.update(trips).set({ status, ...extra }).where(eq(trips.id, id));
  }
}
