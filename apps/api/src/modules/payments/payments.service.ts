import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PaymentsRepository } from './payments.repository';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { RidesRepository } from '../rides/rides.repository';
import { PAYMENT_QUEUE } from '../dispatch/dispatch.module';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly repo: PaymentsRepository,
    private readonly ridesRepo: RidesRepository,
    @InjectQueue(PAYMENT_QUEUE) private readonly paymentQueue: Queue,
  ) {}

  async createPayment(dto: CreatePaymentDto, userId: string, correlationId: string) {
    // Idempotency: return existing if already processed
    const existing = await this.repo.findByIdempotencyKey(dto.idempotencyKey);
    if (existing) {
      this.logger.log({ correlationId, idempotencyKey: dto.idempotencyKey }, 'Idempotent payment returned');
      return existing;
    }

    const status = dto.type === 'CASH' ? 'COLLECTED_BY_DRIVER' : 'PENDING';

    const payment = await this.repo.create({
      rideId: dto.rideId,
      type: dto.type,
      amount: dto.amount,
      idempotencyKey: dto.idempotencyKey,
      status,
    });

    // Enqueue payment processing (both ONLINE and CASH)
    const ride = await this.ridesRepo.findById(dto.rideId);
    await this.paymentQueue.add('PROCESS_PAYMENT', {
      type: 'PROCESS_PAYMENT',
      paymentId: payment.id,
      rideId: dto.rideId,
      riderId: userId,
      driverId: ride?.driverId,
      method: dto.type,
      amount: dto.amount,
      correlationId,
    });

    this.logger.log({ correlationId, paymentId: payment.id, type: dto.type }, 'Payment created');
    return payment;
  }
}
