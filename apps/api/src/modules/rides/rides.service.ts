import { Injectable, NotFoundException, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { RedisService } from '../../redis';
import { RidesRepository } from './rides.repository';
import { CreateRideDto } from './dto/create-ride.dto';
import { DISPATCH_QUEUE } from '../dispatch/dispatch.module';

const BATCH_SIZE = 5;
const BASE_FARE = 80;
const PER_KM_RATE = 12;

@Injectable()
export class RidesService {
  private readonly logger = new Logger(RidesService.name);

  constructor(
    private readonly repo: RidesRepository,
    private readonly redisService: RedisService,
    @InjectQueue(DISPATCH_QUEUE) private readonly dispatchQueue: Queue,
  ) {}

  async createRide(riderId: string, dto: CreateRideDto, correlationId: string) {
    // 1. Fetch surge (cache miss → 1.0)
    const surge = await this.redisService.getSurgeMultiplier(dto.region);

    // 2. Compute estimated fare
    const distanceKm = this.haversine(dto.pickupLat, dto.pickupLng, dto.dropoffLat, dto.dropoffLng);
    const estimatedFare = ((BASE_FARE + distanceKm * PER_KM_RATE) * surge).toFixed(2);

    // 3. Persist ride
    const ride = await this.repo.create({
      riderId,
      region: dto.region,
      surgeMultiplier: surge.toString(),
      estimatedFare,
      pickupLat: dto.pickupLat.toString(),
      pickupLng: dto.pickupLng.toString(),
      dropoffLat: dto.dropoffLat.toString(),
      dropoffLng: dto.dropoffLng.toString(),
    });

    // 4. Fetch available drivers from ZSET (most recently active first)
    const candidates = await this.redisService.getRegionDrivers(dto.region, 50);

    if (candidates.length === 0) {
      await this.repo.updateStatus(ride.id, 'NO_DRIVER_FOUND');
      this.logger.warn({ correlationId, rideId: ride.id }, 'No drivers available');
      return { ...ride, status: 'NO_DRIVER_FOUND' };
    }

    // 5. Store candidate list + init retry count
    await this.redisService.setCandidateDrivers(ride.id, candidates);
    await this.redisService.setRetryCount(ride.id, 0);

    // 6. Enqueue dispatch for first batch
    const firstBatch = candidates.slice(0, BATCH_SIZE);
    await this.dispatchQueue.add('DISPATCH', {
      type: 'DISPATCH',
      rideId: ride.id,
      region: dto.region,
      batchNumber: 0,
      candidateDriverIds: firstBatch,
      correlationId,
    });

    this.logger.log({ correlationId, rideId: ride.id, candidates: candidates.length }, 'Ride created');
    return ride;
  }

  async getRide(rideId: string) {
    const ride = await this.repo.findById(rideId);
    if (!ride) throw new NotFoundException('Ride not found');
    return ride;
  }

  private haversine(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLng = ((lng2 - lng1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
}
