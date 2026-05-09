import { IsNotEmpty, IsNumber, IsString, IsIn } from 'class-validator';

export class UpdateLocationDto {
  @IsNumber()
  lat!: number;

  @IsNumber()
  lng!: number;

  @IsString()
  @IsNotEmpty()
  region!: string;
}

export class AcceptRideDto {
  @IsString()
  @IsNotEmpty()
  rideId!: string;
}

export class RejectRideDto {
  @IsString()
  @IsNotEmpty()
  rideId!: string;
}

export class UpdateStatusDto {
  @IsString()
  @IsIn(['ONLINE', 'OFFLINE'])
  status!: 'ONLINE' | 'OFFLINE';

  @IsString()
  @IsNotEmpty()
  region!: string;
}
