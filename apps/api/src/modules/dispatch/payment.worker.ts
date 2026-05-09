import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { eq } from 'drizzle-orm';
import { RedisService } from '../../redis';
import { payments } from '@repo/database';
import { PAYMENT_QUEUE } from './dispatch.constants';

export interface PaymentJobData {
  type: 'PROCESS_PAYMENT' | 'REFUND';
  paymentId: string;
  rideId: string;
  riderId: string;
  driverId?: string;
  method: 'ONLINE' | 'CASH';
  amount: string;
  correlationId: string;
}

const DATABASE = 'DATABASE';

@Processor(PAYMENT_QUEUE)
export class PaymentWorker extends WorkerHost {
  private readonly logger = new Logger(PaymentWorker.name);

  constructor(
    @Inject(DATABASE) private readonly db: any,
    private readonly redisService: RedisService,
  ) {
    super();
  }

  async process(job: Job<PaymentJobData>): Promise<void> {
    const { type } = job.data;
    if (type === 'PROCESS_PAYMENT') return this.handlePayment(job.data);
    if (type === 'REFUND') return this.handleRefund(job.data);
  }

  private async handlePayment(data: PaymentJobData): Promise<void> {
    const { paymentId, method, rideId, riderId, correlationId } = data;
    this.logger.log({ correlationId, paymentId, method }, 'Processing payment');

    if (method === 'CASH') {
      await this.db
        .update(payments)
        .set({ status: 'COLLECTED_BY_DRIVER' })
        .where(eq(payments.id, paymentId));

      await this.redisService.publish('ride-events', {
        event: 'PAYMENT_SUCCESS',
        rideId,
        riderId,
        driverId: data.driverId,
        correlationId,
        payload: { method: 'CASH' },
      });
      return;
    }

    // ONLINE: simulate PSP
    const success = Math.random() > 0.05;
    const status = success ? 'COMPLETED' : 'FAILED';
    const pspReference = success ? `psp_${Date.now()}_${paymentId.slice(0, 8)}` : null;

    await this.db
      .update(payments)
      .set({ status, pspReference })
      .where(eq(payments.id, paymentId));

    // Notify via pub/sub
    await this.redisService.publish('ride-events', {
      event: success ? 'PAYMENT_SUCCESS' : 'PAYMENT_FAILED',
      rideId,
      riderId,
      driverId: data.driverId,
      paymentId,
      correlationId,
    });
  }

  private async handleRefund(data: PaymentJobData): Promise<void> {
    const { paymentId, correlationId } = data;
    this.logger.log({ correlationId, paymentId }, 'Processing refund');

    await this.db
      .update(payments)
      .set({ status: 'REFUNDED' })
      .where(eq(payments.id, paymentId));
  }
}
