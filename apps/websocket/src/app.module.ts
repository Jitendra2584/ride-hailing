import { Module, OnModuleInit } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { config } from './config';
import { RedisModule } from './redis/redis.module';
import { RideGateway } from './gateways/ride.gateway';
import { RideEventsHandler } from './handlers/ride-events.handler';
import { LocationEventsHandler } from './handlers/location-events.handler';
import { PaymentEventsHandler } from './handlers/payment-events.handler';
import { RoomService } from './services/room.service';
import { ConnectionService } from './services/connection.service';
import { AckTrackerService } from './services/ack-tracker.service';
import { LocationThrottleService } from './services/location-throttle.service';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [config] }),
    RedisModule,
  ],
  providers: [
    RideGateway,
    RideEventsHandler,
    LocationEventsHandler,
    PaymentEventsHandler,
    RoomService,
    ConnectionService,
    AckTrackerService,
    LocationThrottleService,
  ],
})
export class AppModule implements OnModuleInit {
  constructor(
    private readonly rideGateway: RideGateway,
    private readonly rideEventsHandler: RideEventsHandler,
    private readonly locationEventsHandler: LocationEventsHandler,
    private readonly paymentEventsHandler: PaymentEventsHandler,
  ) {}

  onModuleInit() {
    // Pass Socket.IO server to pub/sub handlers after gateway init
    // The server is available after afterInit runs
    setTimeout(() => {
      const server = this.rideGateway.server;
      this.rideEventsHandler.setServer(server);
      this.locationEventsHandler.setServer(server);
      this.paymentEventsHandler.setServer(server);
    }, 0);
  }
}
