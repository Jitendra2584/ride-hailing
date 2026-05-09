import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { Server } from 'socket.io';
import { PubSubService, CHANNELS } from '../redis/pubsub.service';
import { RoomService } from '../services/room.service';
import { AckTrackerService } from '../services/ack-tracker.service';
import { RedisService } from '../redis/redis.service';

interface RideEvent {
  event: string;
  rideId: string;
  driverId?: string;
  riderId?: string;
  correlationId: string;
  payload?: Record<string, any>;
}

@Injectable()
export class RideEventsHandler implements OnModuleInit {
  private readonly logger = new Logger(RideEventsHandler.name);
  private server!: Server;

  constructor(
    private readonly pubsub: PubSubService,
    private readonly roomService: RoomService,
    private readonly ackTracker: AckTrackerService,
    private readonly redis: RedisService,
  ) {}

  setServer(server: Server) {
    this.server = server;
  }

  onModuleInit() {
    this.pubsub.on(CHANNELS.RIDE_EVENTS, (msg: RideEvent) => this.handle(msg));
  }

  private async handle(msg: RideEvent) {
    const { event, rideId, driverId, riderId, correlationId, payload } = msg;

    this.logger.debug({ event, rideId, correlationId }, 'Processing ride event');

    switch (event) {
      case 'NEW_RIDE_REQUEST':
        if (driverId) {
          this.ackTracker.emitWithAck(this.server, driverId, rideId, { rideId, correlationId, ...payload }, correlationId);
        }
        break;

      case 'RIDE_ASSIGNED':
        // Join both driver and rider into ride room
        if (driverId) await this.roomService.joinRideRoom(this.server, driverId, 'DRIVER', rideId);
        if (riderId) await this.roomService.joinRideRoom(this.server, riderId, 'RIDER', rideId);
        this.server.to(this.roomService.rideRoom(rideId)).emit('RIDE_ASSIGNED', { rideId, driverId, correlationId, ...payload });
        break;

      case 'RIDE_ACCEPTED':
        if (driverId) await this.roomService.joinRideRoom(this.server, driverId, 'DRIVER', rideId);
        if (riderId) await this.roomService.joinRideRoom(this.server, riderId, 'RIDER', rideId);
        this.server.to(this.roomService.rideRoom(rideId)).emit('RIDE_ACCEPTED', { rideId, driverId, riderId, correlationId, ...payload });
        // Also emit directly to rider's personal room as fallback
        if (riderId) {
          this.server.to(this.roomService.riderRoom(riderId)).emit('RIDE_ACCEPTED', { rideId, driverId, riderId, correlationId, ...payload });
        }
        break;

      case 'RIDE_STARTED':
        this.server.to(this.roomService.rideRoom(rideId)).emit('RIDE_STARTED', { rideId, correlationId, ...payload });
        break;

      case 'RIDE_ENDED':
        this.server.to(this.roomService.rideRoom(rideId)).emit('RIDE_ENDED', { rideId, correlationId, ...payload });
        if (driverId) this.roomService.leaveRideRoom(this.server, driverId, 'DRIVER', rideId);
        if (riderId) {
          this.roomService.leaveRideRoom(this.server, riderId, 'RIDER', rideId);
          await this.redis.client.srem(`rider:${riderId}:activeRides`, rideId);
        }
        break;

      case 'RIDE_CANCELLED':
        this.server.to(this.roomService.rideRoom(rideId)).emit('RIDE_CANCELLED', { rideId, correlationId, ...payload });
        if (driverId) this.roomService.leaveRideRoom(this.server, driverId, 'DRIVER', rideId);
        if (riderId) {
          this.roomService.leaveRideRoom(this.server, riderId, 'RIDER', rideId);
          await this.redis.client.srem(`rider:${riderId}:activeRides`, rideId);
        }
        break;

      case 'NO_DRIVER_FOUND':
        if (riderId) {
          this.server.to(this.roomService.riderRoom(riderId)).emit('NO_DRIVER_FOUND', { rideId, correlationId, ...payload });
          await this.redis.client.srem(`rider:${riderId}:activeRides`, rideId);
        }
        break;

      case 'PAYMENT_SUCCESS':
      case 'PAYMENT_FAILED':
        if (riderId) {
          this.server.to(this.roomService.riderRoom(riderId)).emit(event, { rideId, correlationId, ...payload });
        }
        if (driverId) {
          this.server.to(this.roomService.driverRoom(driverId)).emit(event, { rideId, correlationId, ...payload });
        }
        break;

      default:
        this.logger.warn({ event, correlationId }, 'Unknown ride event');
    }
  }
}
