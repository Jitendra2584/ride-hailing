import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { Server } from 'socket.io';
import { PubSubService, CHANNELS } from '../redis/pubsub.service';
import { RedisService } from '../redis/redis.service';
import { RoomService } from '../services/room.service';
import { LocationThrottleService } from '../services/location-throttle.service';

interface LocationEvent {
  driverId: string;
  lat: number;
  lng: number;
  region: string;
  correlationId: string;
}

@Injectable()
export class LocationEventsHandler implements OnModuleInit {
  private readonly logger = new Logger(LocationEventsHandler.name);
  private server!: Server;

  constructor(
    private readonly pubsub: PubSubService,
    private readonly redis: RedisService,
    private readonly roomService: RoomService,
    private readonly throttle: LocationThrottleService,
  ) {}

  setServer(server: Server) {
    this.server = server;
  }

  onModuleInit() {
    this.pubsub.on(CHANNELS.LOCATION_EVENTS, (msg: LocationEvent) => this.handle(msg));
  }

  private async handle(msg: LocationEvent) {
    const { driverId, lat, lng, correlationId } = msg;

    // Only broadcast if driver is ON_TRIP
    const meta = await this.redis.getDriverMeta(driverId);
    if (meta?.status !== 'ON_TRIP' || !meta?.rideId) return;

    // Throttle: max 1 broadcast per driver per 2s
    if (!this.throttle.shouldBroadcast(driverId)) return;

    this.server.to(this.roomService.rideRoom(meta.rideId)).emit('DRIVER_LOCATION_UPDATED', {
      driverId,
      lat,
      lng,
      correlationId,
    });
  }
}
