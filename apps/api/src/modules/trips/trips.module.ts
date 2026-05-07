import { Module } from '@nestjs/common';
import { TripsController } from './trips.controller';
import { TripsService } from './trips.service';
import { TripsRepository } from './trips.repository';
import { RidesModule } from '../rides/rides.module';

@Module({
  imports: [RidesModule],
  controllers: [TripsController],
  providers: [TripsService, TripsRepository],
  exports: [TripsRepository],
})
export class TripsModule {}
