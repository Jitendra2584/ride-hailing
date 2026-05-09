import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT } from './redis.constants';

@Injectable()
export class RedisService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  // --- Region Driver ZSET (scored by last-active timestamp) ---
  async addDriverToRegion(region: string, driverId: string, timestamp?: number): Promise<void> {
    await this.redis.zadd(`region:${region}:drivers`, timestamp || Date.now(), driverId);
  }

  async removeDriverFromRegion(region: string, driverId: string): Promise<void> {
    await this.redis.zrem(`region:${region}:drivers`, driverId);
  }

  /** Returns drivers ordered by most recently active first */
  async getRegionDrivers(region: string, count: number): Promise<string[]> {
    return this.redis.zrevrange(`region:${region}:drivers`, 0, count - 1);
  }

  async updateDriverScore(region: string, driverId: string): Promise<void> {
    await this.redis.zadd(`region:${region}:drivers`, Date.now(), driverId);
  }

  // --- Driver Location HASH (TTL 30s) ---
  async setDriverLocation(driverId: string, data: { lat: number; lng: number; region: string }): Promise<void> {
    const key = `driver:${driverId}:location`;
    await this.redis.hset(key, {
      lat: data.lat.toString(),
      lng: data.lng.toString(),
      region: data.region,
      timestamp: Date.now().toString(),
    });
    await this.redis.expire(key, 30);
  }

  async getDriverLocation(driverId: string): Promise<{ lat: number; lng: number; region: string; timestamp: number } | null> {
    const data = await this.redis.hgetall(`driver:${driverId}:location`);
    if (!data || !data['lat']) return null;
    return {
      lat: parseFloat(data['lat']!),
      lng: parseFloat(data['lng']!),
      region: data['region']!,
      timestamp: parseInt(data['timestamp']!, 10),
    };
  }

  // --- Driver Meta HASH ---
  async setDriverMeta(driverId: string, meta: Record<string, string>): Promise<void> {
    await this.redis.hset(`driver:${driverId}:meta`, meta);
  }

  async getDriverMeta(driverId: string): Promise<Record<string, string>> {
    return this.redis.hgetall(`driver:${driverId}:meta`);
  }

  // --- Distributed Lock (SETNX + Lua release) ---
  async acquireLock(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    const result = await this.redis.set(key, value, 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }

  async releaseLock(key: string, expectedValue: string): Promise<boolean> {
    const script = `if redis.call("get",KEYS[1])==ARGV[1] then return redis.call("del",KEYS[1]) else return 0 end`;
    const result = await this.redis.eval(script, 1, key, expectedValue);
    return result === 1;
  }

  // --- Surge ---
  async getSurgeMultiplier(region: string): Promise<number> {
    const val = await this.redis.get(`surge:${region}`);
    return val ? parseFloat(val) : 1.0;
  }

  async setSurgeMultiplier(region: string, multiplier: number): Promise<void> {
    await this.redis.set(`surge:${region}`, multiplier.toString());
  }

  // --- Ride Candidate Drivers (LIST) ---
  async setCandidateDrivers(rideId: string, driverIds: string[]): Promise<void> {
    const key = `ride:${rideId}:candidateDrivers`;
    if (driverIds.length > 0) {
      await this.redis.del(key);
      await this.redis.rpush(key, ...driverIds);
      await this.redis.expire(key, 300);
    }
  }

  async getCandidateDrivers(rideId: string): Promise<string[]> {
    return this.redis.lrange(`ride:${rideId}:candidateDrivers`, 0, -1);
  }

  async removeCandidate(rideId: string, driverId: string): Promise<void> {
    await this.redis.lrem(`ride:${rideId}:candidateDrivers`, 0, driverId);
  }

  // --- Retry Count ---
  async setRetryCount(rideId: string, count: number): Promise<void> {
    const key = `ride:${rideId}:retryCount`;
    await this.redis.set(key, count.toString(), 'EX', 300);
  }

  async getRetryCount(rideId: string): Promise<number> {
    const val = await this.redis.get(`ride:${rideId}:retryCount`);
    return val ? parseInt(val, 10) : 0;
  }

  async incrementRetryCount(rideId: string): Promise<number> {
    const key = `ride:${rideId}:retryCount`;
    const count = await this.redis.incr(key);
    await this.redis.expire(key, 300);
    return count;
  }

  // --- Dispatch ACK tracking ---
  async setDispatchAck(rideId: string, driverId: string): Promise<void> {
    await this.redis.set(`dispatch:${rideId}:${driverId}:acked`, '1', 'EX', 12);
  }

  // --- Rider Active Rides SET ---
  async addRiderActiveRide(riderId: string, rideId: string): Promise<void> {
    await this.redis.sadd(`rider:${riderId}:activeRides`, rideId);
  }

  async removeRiderActiveRide(riderId: string, rideId: string): Promise<void> {
    await this.redis.srem(`rider:${riderId}:activeRides`, rideId);
  }

  async getRiderActiveRideCount(riderId: string): Promise<number> {
    return this.redis.scard(`rider:${riderId}:activeRides`);
  }

  async getRiderActiveRides(riderId: string): Promise<string[]> {
    return this.redis.smembers(`rider:${riderId}:activeRides`);
  }

  // --- Pub/Sub (always includes correlationId) ---
  async publish(channel: string, payload: Record<string, any>): Promise<void> {
    await this.redis.publish(channel, JSON.stringify(payload));
  }

  // --- Ride OTP ---
  async setRideOtp(rideId: string, otp: number): Promise<void> {
    await this.redis.set(`ride:${rideId}:otp`, otp.toString(), 'EX', 3600);
  }

  async getRideOtp(rideId: string): Promise<number | null> {
    const val = await this.redis.get(`ride:${rideId}:otp`);
    return val ? parseInt(val, 10) : null;
  }
}
