import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { drivers } from '@repo/database';

const DATABASE = 'DATABASE';

@Injectable()
export class DriversRepository {
  constructor(@Inject(DATABASE) private readonly db: any) {}

  async updateStatus(driverId: string, status: string) {
    await this.db.update(drivers).set({ status }).where(eq(drivers.id, driverId));
  }

  async findById(driverId: string) {
    const [driver] = await this.db.select().from(drivers).where(eq(drivers.id, driverId)).limit(1);
    return driver || null;
  }
}
