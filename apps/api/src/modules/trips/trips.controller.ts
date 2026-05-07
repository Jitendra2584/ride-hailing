import { Controller, Post, Param, Req } from '@nestjs/common';
import { TripsService } from './trips.service';

@Controller('v1/trips')
export class TripsController {
  constructor(private readonly tripsService: TripsService) {}

  @Post(':id/start')
  startTrip(@Param('id') id: string, @Req() req: any) {
    return this.tripsService.startTrip(id, req.correlationId);
  }

  @Post(':id/end')
  endTrip(@Param('id') id: string, @Req() req: any) {
    return this.tripsService.endTrip(id, req.correlationId);
  }
}
