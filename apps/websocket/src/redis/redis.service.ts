import { Injectable, OnModuleDestroy, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  readonly client: Redis;
  readonly adapterPub: Redis;
  readonly adapterSub: Redis;

  constructor(private readonly configService: ConfigService) {
    const url = this.configService.get<string>('redisUrl')!;
    const opts = { maxRetriesPerRequest: null, lazyConnect: false };

    this.client = new Redis(url, opts);
    this.adapterPub = new Redis(url, opts);
    this.adapterSub = new Redis(url, opts);

    this.client.on('error', (e) => this.logger.error('Redis client error', e.message));
  }

  async onModuleDestroy() {
    await Promise.allSettled([this.client.quit(), this.adapterPub.quit(), this.adapterSub.quit()]);
  }

  // socket:{userId} HASH
  async setSocketMeta(userId: string, data: { socketId: string; role: string; region: string; connectedAt: number }, ttl: number) {
    const key = `socket:${userId}`;
    await this.client.hset(key, data as any);
    await this.client.expire(key, ttl);
  }

  async getSocketMeta(userId: string) {
    return this.client.hgetall(`socket:${userId}`);
  }

  async deleteSocketMeta(userId: string) {
    await this.client.del(`socket:${userId}`);
  }

  // dispatch ACK
  async setDispatchAck(rideId: string, driverId: string) {
    await this.client.set(`dispatch:${rideId}:${driverId}:acked`, '1', 'EX', 12);
  }

  // driver meta (read-only, owned by API)
  async getDriverMeta(driverId: string): Promise<Record<string, string>> {
    return this.client.hgetall(`driver:${driverId}:meta`);
  }

  // region drivers ZSET
  async addDriverToRegion(region: string, driverId: string) {
    await this.client.zadd(`region:${region}:drivers`, Date.now(), driverId);
  }

  async removeDriverFromRegion(region: string, driverId: string) {
    await this.client.zrem(`region:${region}:drivers`, driverId);
  }
}
