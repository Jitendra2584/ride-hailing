import { Injectable, Logger } from '@nestjs/common';
import { Server } from 'socket.io';
import { AuthenticatedSocket } from '../middleware/socket-auth.middleware';

@Injectable()
export class RoomService {
  private readonly logger = new Logger(RoomService.name);

  driverRoom(driverId: string) { return `driver:${driverId}`; }
  riderRoom(riderId: string) { return `rider:${riderId}`; }
  rideRoom(rideId: string) { return `ride:${rideId}`; }
  regionRoom(region: string) { return `region:${region}`; }

  joinPersonalRoom(socket: AuthenticatedSocket) {
    const { userId, role } = socket.data;
    const room = role === 'DRIVER' ? this.driverRoom(userId) : this.riderRoom(userId);
    socket.join(room);
    this.logger.debug({ userId, role, room }, 'Joined personal room');
  }

  joinRegion(socket: AuthenticatedSocket) {
    if (socket.data.role === 'DRIVER' && socket.data.region) {
      socket.join(this.regionRoom(socket.data.region));
    }
  }

  leaveRegion(socket: AuthenticatedSocket) {
    if (socket.data.role === 'DRIVER' && socket.data.region) {
      socket.leave(this.regionRoom(socket.data.region));
    }
  }

  async joinRideRoom(server: Server, userId: string, role: 'DRIVER' | 'RIDER', rideId: string) {
    const personalRoom = role === 'DRIVER' ? this.driverRoom(userId) : this.riderRoom(userId);
    // Fetch all sockets in the user's personal room and join them to ride room
    await server.in(personalRoom).socketsJoin(this.rideRoom(rideId));
    this.logger.debug({ userId, rideId }, 'Joined ride room');
  }

  leaveRideRoom(server: Server, userId: string, role: 'DRIVER' | 'RIDER', rideId: string) {
    const personalRoom = role === 'DRIVER' ? this.driverRoom(userId) : this.riderRoom(userId);
    server.in(personalRoom).socketsLeave(this.rideRoom(rideId));
  }

  cleanupOnDisconnect(socket: AuthenticatedSocket) {
    // Socket.IO auto-removes from all rooms on disconnect, but log it
    if (socket.data.tokenExpTimer) {
      clearTimeout(socket.data.tokenExpTimer);
    }
  }
}
