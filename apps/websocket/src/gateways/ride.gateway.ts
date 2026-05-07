import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayInit,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  ConnectedSocket,
  MessageBody,
} from '@nestjs/websockets';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Server } from 'socket.io';
import { createSocketAuthMiddleware, AuthenticatedSocket } from '../middleware/socket-auth.middleware';
import { ConnectionService } from '../services/connection.service';
import { RoomService } from '../services/room.service';
import { RedisService } from '../redis/redis.service';

@WebSocketGateway({
  cors: { origin: '*' },
  transports: ['websocket', 'polling'],
})
export class RideGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server!: Server;
  private readonly logger = new Logger(RideGateway.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly connectionService: ConnectionService,
    private readonly roomService: RoomService,
    private readonly redis: RedisService,
  ) {}

  afterInit(server: Server) {
    const jwtSecret = this.configService.get<string>('jwtSecret')!;
    const tokenRefreshWarnSec = this.configService.get<number>('tokenRefreshWarnSec')!;

    server.use(createSocketAuthMiddleware(jwtSecret, tokenRefreshWarnSec));
    this.logger.log('Ride Gateway initialized');
  }

  async handleConnection(socket: AuthenticatedSocket) {
    await this.connectionService.handleConnect(socket, this.server);
  }

  async handleDisconnect(socket: AuthenticatedSocket) {
    await this.connectionService.handleDisconnect(socket, this.server);
  }

  @SubscribeMessage('DRIVER_ONLINE')
  async handleDriverOnline(@ConnectedSocket() socket: AuthenticatedSocket) {
    if (socket.data.role !== 'DRIVER') return;
    const { userId, region } = socket.data;

    this.roomService.joinRegion(socket);
    await this.redis.addDriverToRegion(region, userId);

    this.logger.log({ userId, region }, 'Driver online');
    return { event: 'DRIVER_ONLINE_ACK', data: { status: 'ok' } };
  }

  @SubscribeMessage('DRIVER_OFFLINE')
  async handleDriverOffline(@ConnectedSocket() socket: AuthenticatedSocket) {
    if (socket.data.role !== 'DRIVER') return;
    const { userId, region } = socket.data;

    this.roomService.leaveRegion(socket);
    await this.redis.removeDriverFromRegion(region, userId);

    this.logger.log({ userId, region }, 'Driver offline');
    return { event: 'DRIVER_OFFLINE_ACK', data: { status: 'ok' } };
  }

  @SubscribeMessage('DRIVER_ACK_RIDE')
  async handleDriverAckRide(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { rideId: string; correlationId: string },
  ) {
    if (socket.data.role !== 'DRIVER') return;

    await this.redis.setDispatchAck(data.rideId, socket.data.userId);
    this.logger.debug({ userId: socket.data.userId, rideId: data.rideId, correlationId: data.correlationId }, 'Driver ACK ride request');
    return { event: 'DRIVER_ACK_RIDE_ACK', data: { status: 'ok' } };
  }
}
