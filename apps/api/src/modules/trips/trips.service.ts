import { Injectable, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { RedisService } from '../../redis';
import { TripsRepository } from './trips.repository';
import { RidesRepository } from '../rides/rides.repository';
import { PAYMENT_QUEUE } from '../dispatch/dispatch.module';

@Injectable()
export class TripsService {
  private readonly logger = new Logger(TripsService.name);

  constructor(
    private readonly repo: TripsRepository,
    private readonly ridesRepo: RidesRepository,
    private readonly redisService: RedisService,
    @InjectQueue(PAYMENT_QUEUE) private readonly paymentQueue: Queue,
  ) {}

  async startTrip(tripId: string, correlationId: string) {
    const trip = await this.repo.findById(tripId);
    if (!trip) throw new NotFoundException('Trip not found');
    if (trip.status !== 'STARTED') throw new BadRequestException('Trip cannot be started');

    // Update ride status to STARTED
    await this.ridesRepo.updateStatus(trip.rideId, 'STARTED');

    this.logger.log({ correlationId, tripId }, 'Trip started');
    return { tripId, status: 'STARTED' };
  }

  async endTrip(tripId: string, correlationId: string) {
    const trip = await this.repo.findById(tripId);
    if (!trip) throw new NotFoundException('Trip not found');
    if (trip.status !== 'STARTED') throw new BadRequestException('Trip is not in STARTED status');

    const ride = await this.ridesRepo.findById(trip.rideId);
    if (!ride) throw new NotFoundException('Ride not found');

    // Compute actual fare using stored surge multiplier (not re-fetched)
    const distanceKm = this.haversine(
      parseFloat(ride.pickupLat), parseFloat(ride.pickupLng),
      parseFloat(ride.dropoffLat), parseFloat(ride.dropoffLng)
    );
    const actualFare = ride.estimatedFare; // MVP: use estimated fare

    // Update trip
    await this.repo.updateStatus(tripId, 'ENDED', {
      endedAt: new Date(),
      actualFare,
      distanceKm: distanceKm.toFixed(2),
    });

    // Update ride status
    await this.ridesRepo.updateStatus(ride.id, 'ENDED');

    // Transition driver: ON_TRIP → ONLINE, re-add to ZSET
    if (ride.driverId) {
      const meta = await this.redisService.getDriverMeta(ride.driverId);
      const region = meta.region || ride.region;
      await this.redisService.addDriverToRegion(region, ride.driverId);
      await this.redisService.setDriverMeta(ride.driverId, { status: 'ONLINE' });
    }

    // Enqueue payment
    await this.paymentQueue.add('PROCESS_PAYMENT', {
      type: 'PROCESS_PAYMENT',
      rideId: ride.id,
      riderId: ride.riderId,
      amount: actualFare,
      method: 'ONLINE', // determined at ride creation, simplified here
      correlationId,
    });

    // Publish RIDE_ENDED event
    await this.redisService.publish('ride-events', {
      event: 'RIDE_ENDED',
      rideId: ride.id,
      driverId: ride.driverId,
      riderId: ride.riderId,
      correlationId,
    });

    this.logger.log({ correlationId, tripId, rideId: ride.id }, 'Trip ended');
    return { tripId, status: 'ENDED', actualFare };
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
