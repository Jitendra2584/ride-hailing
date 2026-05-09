import { Injectable, ConflictException, BadRequestException, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../../redis';
import { DriversRepository } from './drivers.repository';
import { RidesRepository } from '../rides/rides.repository';
import { UpdateLocationDto, AcceptRideDto, RejectRideDto, UpdateStatusDto } from './dto/driver.dto';
import { DISPATCH_QUEUE } from '../dispatch/dispatch.module';

@Injectable()
export class DriversService {
  private readonly logger = new Logger(DriversService.name);
  private readonly thresholdMeters: number;

  constructor(
    private readonly repo: DriversRepository,
    private readonly ridesRepo: RidesRepository,
    private readonly redisService: RedisService,
    @InjectQueue(DISPATCH_QUEUE) private readonly dispatchQueue: Queue,
    config: ConfigService,
  ) {
    this.thresholdMeters = config.get<number>('location.thresholdMeters', 100);
  }

  async updateLocation(driverId: string, dto: UpdateLocationDto, correlationId: string) {
    const current = await this.redisService.getDriverLocation(driverId);

    if (current) {
      // Skip if same region and below movement threshold
      if (current.region === dto.region) {
        const distance = this.haversineMeters(current.lat, current.lng, dto.lat, dto.lng);
        if (distance < this.thresholdMeters) {
          return { skipped: true };
        }
      }

      // Region changed: move between ZSETs
      if (current.region !== dto.region) {
        await this.redisService.removeDriverFromRegion(current.region, driverId);
        await this.redisService.addDriverToRegion(dto.region, driverId);
        await this.redisService.setDriverMeta(driverId, { region: dto.region });
      } else {
        // Same region: update score (last-active timestamp)
        await this.redisService.updateDriverScore(dto.region, driverId);
      }
    } else {
      // First update — add to ZSET
      await this.redisService.addDriverToRegion(dto.region, driverId);
      await this.redisService.setDriverMeta(driverId, { region: dto.region, status: 'ONLINE' });
    }

    // Store location HASH with TTL 30s
    await this.redisService.setDriverLocation(driverId, { lat: dto.lat, lng: dto.lng, region: dto.region });

    // Publish lightweight location event for WS service
    await this.redisService.publish('location-events', {
      driverId,
      lat: dto.lat,
      lng: dto.lng,
      region: dto.region,
      correlationId,
    });

    return { updated: true };
  }

  async rejectRide(driverId: string, dto: RejectRideDto, correlationId: string) {
    const { rideId } = dto;
    await this.redisService.removeCandidate(rideId, driverId);
    this.logger.log({ correlationId, rideId, driverId }, 'Driver rejected ride');
    return { rideId, driverId, status: 'REJECTED' };
  }

  async acceptRide(driverId: string, dto: AcceptRideDto, correlationId: string) {
    const { rideId } = dto;

    // 1. Acquire driver lock (prevents one driver being assigned to two rides)
    const driverLockKey = `driver:${driverId}:lock`;
    const driverLocked = await this.redisService.acquireLock(driverLockKey, rideId, 5);
    if (!driverLocked) {
      throw new ConflictException('Driver is already processing another ride');
    }

    // 2. Acquire ride lock (prevents two drivers accepting same ride)
    const rideLockKey = `ride:${rideId}:lock`;
    const rideLocked = await this.redisService.acquireLock(rideLockKey, driverId, 30);
    if (!rideLocked) {
      await this.redisService.releaseLock(driverLockKey, rideId);
      throw new ConflictException('Ride already accepted by another driver');
    }

    // 3. Verify ride is still REQUESTED
    const ride = await this.ridesRepo.findById(rideId);
    if (!ride || ride.status !== 'REQUESTED') {
      await this.redisService.releaseLock(driverLockKey, rideId);
      await this.redisService.releaseLock(rideLockKey, driverId);
      throw new BadRequestException('Ride is no longer available');
    }

    // 4. Transition driver: ONLINE → ON_TRIP
    const meta = await this.redisService.getDriverMeta(driverId);
    const region = meta.region || ride.region;
    await this.redisService.removeDriverFromRegion(region, driverId);
    await this.redisService.setDriverMeta(driverId, { status: 'ON_TRIP' });
    await this.repo.updateStatus(driverId, 'ON_TRIP');

    // 5. Update ride: REQUESTED → ACCEPTED
    await this.ridesRepo.updateStatus(rideId, 'ACCEPTED', { driverId });

    // 6. Release locks
    await this.redisService.releaseLock(driverLockKey, rideId);
    await this.redisService.releaseLock(rideLockKey, driverId);

    // 7. Publish RIDE_ACCEPTED event with OTP
    const otp = await this.redisService.getRideOtp(rideId);
    await this.redisService.publish('ride-events', {
      event: 'RIDE_ACCEPTED',
      rideId,
      driverId,
      riderId: ride.riderId,
      correlationId,
      payload: { otp },
    });

    this.logger.log({ correlationId, rideId, driverId }, 'Ride accepted');
    return { rideId, driverId, status: 'ACCEPTED', otp };
  }

  async updateStatus(driverId: string, dto: UpdateStatusDto, correlationId: string) {
    if (dto.status === 'ONLINE') {
      await this.redisService.addDriverToRegion(dto.region, driverId);
      await this.redisService.setDriverMeta(driverId, { status: 'ONLINE', region: dto.region });
    } else {
      // OFFLINE — remove from ZSET
      const meta = await this.redisService.getDriverMeta(driverId);
      const region = meta.region || dto.region;
      await this.redisService.removeDriverFromRegion(region, driverId);
      await this.redisService.setDriverMeta(driverId, { status: 'OFFLINE' });
    }

    await this.repo.updateStatus(driverId, dto.status);
    this.logger.log({ correlationId, driverId, status: dto.status }, 'Driver status updated');
    return { driverId, status: dto.status };
  }

  private haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const R = 6371000;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLng = ((lng2 - lng1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
}
