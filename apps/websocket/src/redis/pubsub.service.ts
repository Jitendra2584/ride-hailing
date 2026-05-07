import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter } from 'events';
import Redis from 'ioredis';

export const CHANNELS = {
  RIDE_EVENTS: 'ride-events',
  LOCATION_EVENTS: 'location-events',
  PAYMENT_EVENTS: 'payment-events',
} as const;

@Injectable()
export class PubSubService extends EventEmitter implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PubSubService.name);
  private subscriber: Redis;

  constructor(private readonly configService: ConfigService) {
    super();
    const url = this.configService.get<string>('redisUrl')!;
    this.subscriber = new Redis(url, { maxRetriesPerRequest: null });
  }

  async onModuleInit() {
    await this.subscriber.subscribe(CHANNELS.RIDE_EVENTS, CHANNELS.LOCATION_EVENTS, CHANNELS.PAYMENT_EVENTS);

    this.subscriber.on('message', (channel: string, message: string) => {
      try {
        const payload = JSON.parse(message);
        this.emit(channel, payload);
      } catch (e) {
        this.logger.error({ channel, err: (e as Error).message }, 'Failed to parse pub/sub message');
      }
    });

    this.logger.log('Subscribed to Redis channels: ride-events, location-events, payment-events');
  }

  async onModuleDestroy() {
    await this.subscriber.quit();
  }
}
