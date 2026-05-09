import { Processor, WorkerHost, InjectQueue } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../../redis';
import { rides } from '@repo/database';
import { DISPATCH_QUEUE, PAYMENT_QUEUE } from './dispatch.constants';

export interface DispatchJobData {
  type: 'DISPATCH' | 'RETRY_CHECK';
  rideId: string;
  region: string;
  batchNumber: number;
  candidateDriverIds?: string[];
  correlationId: string;
  estimatedFare?: string;
}

const DATABASE = 'DATABASE';

@Processor(DISPATCH_QUEUE)
export class DispatchWorker extends WorkerHost {
  private readonly logger = new Logger(DispatchWorker.name);
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly batchSize: number;

  constructor(
    private readonly redisService: RedisService,
    @Inject(DATABASE) private readonly db: any,
    @InjectQueue(DISPATCH_QUEUE) private readonly dispatchQueue: Queue,
    @InjectQueue(PAYMENT_QUEUE) private readonly paymentQueue: Queue,
    config: ConfigService,
  ) {
    super();
    this.maxRetries = config.get<number>('dispatch.maxRetries', 3);
    this.retryDelayMs = config.get<number>('dispatch.retryDelayMs', 10000);
    this.batchSize = config.get<number>('dispatch.batchSize', 5);
  }

  async process(job: Job<DispatchJobData>): Promise<void> {
    const { type } = job.data;
    if (type === 'DISPATCH') return this.handleDispatch(job.data);
    if (type === 'RETRY_CHECK') return this.handleRetryCheck(job.data);
  }

  private async handleDispatch(data: DispatchJobData): Promise<void> {
    const { rideId, region, batchNumber, candidateDriverIds, correlationId, estimatedFare } = data;
    this.logger.log({ correlationId, rideId, batchNumber }, 'Dispatching ride to drivers');

    // Publish NEW_RIDE_REQUEST to each candidate driver via Redis Pub/Sub
    for (const driverId of candidateDriverIds || []) {
      await this.redisService.publish('ride-events', {
        event: 'NEW_RIDE_REQUEST',
        rideId,
        driverId,
        region,
        correlationId,
        payload: { estimatedFare },
      });
      // Track ACK with TTL
      await this.redisService.setDispatchAck(rideId, driverId);
    }

    // Schedule delayed RETRY_CHECK
    await this.dispatchQueue.add(
      'RETRY_CHECK',
      { type: 'RETRY_CHECK', rideId, region, batchNumber, correlationId } as DispatchJobData,
      { delay: this.retryDelayMs }
    );
  }

  private async handleRetryCheck(data: DispatchJobData): Promise<void> {
    const { rideId, region, batchNumber, correlationId } = data;

    // Check if ride is already accepted
    const [ride] = await this.db
      .select({ status: rides.status, riderId: rides.riderId })
      .from(rides)
      .where(eq(rides.id, rideId))
      .limit(1);

    if (!ride || ride.status !== 'REQUESTED') {
      this.logger.log({ correlationId, rideId }, 'Ride no longer needs dispatch');
      return;
    }

    const retryCount = await this.redisService.incrementRetryCount(rideId);

    if (retryCount > this.maxRetries) {
      // Exhaust — mark NO_DRIVER_FOUND
      await this.db
        .update(rides)
        .set({ status: 'NO_DRIVER_FOUND', updatedAt: new Date() })
        .where(eq(rides.id, rideId));

      await this.redisService.removeRiderActiveRide(ride.riderId, rideId);

      // Notify rider via pub/sub
      await this.redisService.publish('ride-events', {
        event: 'NO_DRIVER_FOUND',
        rideId,
        riderId: ride.riderId,
        correlationId,
      });

      this.logger.log({ correlationId, rideId }, 'Ride exhausted all retries');
      return;
    }

    // Fetch next batch from candidate list
    const allCandidates = await this.redisService.getCandidateDrivers(rideId);
    const nextBatch = batchNumber + 1;
    const start = nextBatch * this.batchSize;
    const nextCandidateIds = allCandidates.slice(start, start + this.batchSize);

    if (nextCandidateIds.length === 0) {
      await this.db
        .update(rides)
        .set({ status: 'NO_DRIVER_FOUND', updatedAt: new Date() })
        .where(eq(rides.id, rideId));

      await this.redisService.removeRiderActiveRide(ride.riderId, rideId);

      await this.redisService.publish('ride-events', {
        event: 'NO_DRIVER_FOUND',
        rideId,
        riderId: ride.riderId,
        correlationId,
      });
      return;
    }

    // Dispatch next batch
    await this.dispatchQueue.add('DISPATCH', {
      type: 'DISPATCH',
      rideId,
      region,
      batchNumber: nextBatch,
      candidateDriverIds: nextCandidateIds,
      correlationId,
      estimatedFare: data.estimatedFare,
    });
  }
}
