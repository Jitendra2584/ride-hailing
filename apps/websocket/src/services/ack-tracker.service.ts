import { Injectable, Logger } from '@nestjs/common';
import { Server } from 'socket.io';
import { RedisService } from '../redis/redis.service';
import { RoomService } from './room.service';

const ACK_TIMEOUT_MS = 3000;

@Injectable()
export class AckTrackerService {
  private readonly logger = new Logger(AckTrackerService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly roomService: RoomService,
  ) {}

  /**
   * Emit NEW_RIDE_REQUEST to a driver with ACK tracking.
   * Sets dispatch:{rideId}:{driverId}:acked in Redis on successful delivery.
   */
  emitWithAck(server: Server, driverId: string, rideId: string, payload: Record<string, any>, correlationId: string) {
    const room = this.roomService.driverRoom(driverId);

    server.to(room).timeout(ACK_TIMEOUT_MS).emit('NEW_RIDE_REQUEST', payload, async (err: any, responses: any[]) => {
      if (err || !responses?.length) {
        this.logger.warn({ correlationId, rideId, driverId }, 'Dispatch ACK timeout — driver did not acknowledge');
        return;
      }

      // Driver socket received the event
      await this.redis.setDispatchAck(rideId, driverId);
      this.logger.debug({ correlationId, rideId, driverId }, 'Dispatch ACK received');
    });
  }
}
