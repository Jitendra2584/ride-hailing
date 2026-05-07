import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { payments } from '@repo/database';

const DATABASE = 'DATABASE';

@Injectable()
export class PaymentsRepository {
  constructor(@Inject(DATABASE) private readonly db: any) {}

  async create(data: { rideId: string; type: string; amount: string; idempotencyKey: string; status: string }) {
    const [payment] = await this.db.insert(payments).values(data).returning();
    return payment;
  }

  async findByIdempotencyKey(key: string) {
    const [payment] = await this.db.select().from(payments).where(eq(payments.idempotencyKey, key)).limit(1);
    return payment || null;
  }
}
