import { Controller, Post, Get, Body, Param, Req } from '@nestjs/common';
import { RidesService } from './rides.service';
import { CreateRideDto } from './dto/create-ride.dto';

@Controller('v1/rides')
export class RidesController {
  constructor(private readonly ridesService: RidesService) {}

  @Post()
  createRide(@Body() dto: CreateRideDto, @Req() req: any) {
    return this.ridesService.createRide(req.userId, dto, req.correlationId);
  }

  @Get(':id')
  getRide(@Param('id') id: string) {
    return this.ridesService.getRide(id);
  }
}
