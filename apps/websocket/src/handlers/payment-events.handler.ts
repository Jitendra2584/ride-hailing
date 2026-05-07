import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { Server } from 'socket.io';
import { PubSubService, CHANNELS } from '../redis/pubsub.service';
import { RoomService } from '../services/room.service';

interface PaymentEvent {
  event: 'PAYMENT_SUCCESS' | 'PAYMENT_FAILED';
  rideId: string;
  riderId: string;
  correlationId: string;
  payload?: Record<string, any>;
}

@Injectable()
export class PaymentEventsHandler implements OnModuleInit {
  private readonly logger = new Logger(PaymentEventsHandler.name);
  private server!: Server;

  constructor(
    private readonly pubsub: PubSubService,
    private readonly roomService: RoomService,
  ) {}

  setServer(server: Server) {
    this.server = server;
  }

  onModuleInit() {
    this.pubsub.on(CHANNELS.PAYMENT_EVENTS, (msg: PaymentEvent) => this.handle(msg));
  }

  private handle(msg: PaymentEvent) {
    const { event, rideId, riderId, correlationId, payload } = msg;

    this.server.to(this.roomService.riderRoom(riderId)).emit(event, {
      rideId,
      correlationId,
      ...payload,
    });

    this.logger.debug({ event, rideId, riderId, correlationId }, 'Payment event emitted');
  }
}
