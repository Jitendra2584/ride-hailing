import { IsNotEmpty, IsNumber, IsString, IsIn } from 'class-validator';

export class CreateRideDto {
  @IsString()
  @IsNotEmpty()
  region!: string;

  @IsNumber()
  pickupLat!: number;

  @IsNumber()
  pickupLng!: number;

  @IsNumber()
  dropoffLat!: number;

  @IsNumber()
  dropoffLng!: number;

  @IsString()
  @IsIn(['ONLINE', 'CASH'])
  paymentMethod!: 'ONLINE' | 'CASH';
}
