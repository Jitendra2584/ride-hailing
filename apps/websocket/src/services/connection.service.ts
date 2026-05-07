import { Injectable, Logger } from '@nestjs/common';
import { Server } from 'socket.io';
import { RedisService } from '../redis/redis.service';
import { RoomService } from './room.service';
import { AuthenticatedSocket } from '../middleware/socket-auth.middleware';

const SESSION_TTL = 86400; // 24h

@Injectable()
export class ConnectionService {
  private readonly logger = new Logger(ConnectionService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly roomService: RoomService,
  ) {}

  async handleConnect(socket: AuthenticatedSocket, server: Server) {
    const { userId, role, region } = socket.data;

    // Join personal room
    this.roomService.joinPersonalRoom(socket);

    // Store socket metadata in Redis
    await this.redis.setSocketMeta(userId, {
      socketId: socket.id,
      role,
      region,
      connectedAt: Date.now(),
    }, SESSION_TTL);

    // Driver-specific: check state and join region
    if (role === 'DRIVER') {
      const meta = await this.redis.getDriverMeta(userId);
      if (meta?.status === 'ONLINE' || meta?.status === 'ON_TRIP') {
        this.roomService.joinRegion(socket);
        await this.redis.addDriverToRegion(region, userId);
      }
      // Rejoin ride room if driver is on an active trip
      if (meta?.status === 'ON_TRIP' && meta?.rideId) {
        this.roomService.joinRideRoom(server, userId, role, meta.rideId);
      }
    }

    // Rider-specific: rejoin ride room if active ride
    if (role === 'RIDER') {
      const meta = await this.redis.getSocketMeta(userId);
      // Check if rider has active ride (API sets this in rider meta)
      const riderMeta = await this.redis.client.hgetall(`rider:${userId}:meta`);
      if (riderMeta?.activeRideId) {
        this.roomService.joinRideRoom(server, userId, role, riderMeta.activeRideId);
      }
    }

    this.logger.log({ userId, role, region, socketId: socket.id }, 'Client connected');
  }

  async handleDisconnect(socket: AuthenticatedSocket, server: Server) {
    const { userId, role, region } = socket.data;
    if (!userId) return;

    // Delete socket metadata
    await this.redis.deleteSocketMeta(userId);

    // Driver-specific cleanup
    if (role === 'DRIVER') {
      const meta = await this.redis.getDriverMeta(userId);

      if (meta?.status === 'ON_TRIP' && meta?.rideId) {
        // Driver disconnected during trip — notify rider
        server.to(this.roomService.rideRoom(meta.rideId)).emit('DRIVER_DISCONNECTED_DURING_TRIP', {
          rideId: meta.rideId,
          driverId: userId,
        });
        // Do NOT remove from region — they're on a trip
      } else {
        // Remove from region ZSET (prevents stale dispatch entries)
        await this.redis.removeDriverFromRegion(region, userId);
      }
    }

    this.roomService.cleanupOnDisconnect(socket);
    this.logger.log({ userId, role, socketId: socket.id }, 'Client disconnected');
  }
}
