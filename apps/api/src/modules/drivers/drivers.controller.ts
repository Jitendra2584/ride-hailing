import { Controller, Post, Body, Param, Req } from '@nestjs/common';
import { DriversService } from './drivers.service';
import { UpdateLocationDto, AcceptRideDto, RejectRideDto, UpdateStatusDto } from './dto/driver.dto';

@Controller('v1/drivers')
export class DriversController {
  constructor(private readonly driversService: DriversService) {}

  @Post(':id/location')
  updateLocation(@Param('id') id: string, @Body() dto: UpdateLocationDto, @Req() req: any) {
    return this.driversService.updateLocation(id, dto, req.correlationId);
  }

  @Post(':id/accept')
  acceptRide(@Param('id') id: string, @Body() dto: AcceptRideDto, @Req() req: any) {
    return this.driversService.acceptRide(id, dto, req.correlationId);
  }

  @Post(':id/reject')
  rejectRide(@Param('id') id: string, @Body() dto: RejectRideDto, @Req() req: any) {
    return this.driversService.rejectRide(id, dto, req.correlationId);
  }

  @Post(':id/status')
  updateStatus(@Param('id') id: string, @Body() dto: UpdateStatusDto, @Req() req: any) {
    return this.driversService.updateStatus(id, dto, req.correlationId);
  }
}
