import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { envConfig } from './common/config/env.config';
import { CorrelationIdMiddleware } from './common/middleware/correlation-id.middleware';
import { AuthMiddleware } from './common/middleware/auth.middleware';
import { DatabaseModule } from './database/database.module';
import { RedisModule } from './redis';
import { DispatchModule } from './modules/dispatch/dispatch.module';
import { RidesModule } from './modules/rides/rides.module';
import { DriversModule } from './modules/drivers/drivers.module';
import { TripsModule } from './modules/trips/trips.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { AppController } from './app.controller';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [envConfig] }),
    DatabaseModule,
    RedisModule,
    DispatchModule,
    RidesModule,
    DriversModule,
    TripsModule,
    PaymentsModule,
  ],
  controllers: [AppController],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(CorrelationIdMiddleware).forRoutes('*');
    consumer.apply(AuthMiddleware).forRoutes('v1/*');
  }
}
