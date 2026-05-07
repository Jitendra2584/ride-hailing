import { IsNotEmpty, IsString, IsIn } from 'class-validator';

export class CreatePaymentDto {
  @IsString()
  @IsNotEmpty()
  rideId!: string;

  @IsString()
  @IsNotEmpty()
  amount!: string;

  @IsString()
  @IsIn(['ONLINE', 'CASH'])
  type!: 'ONLINE' | 'CASH';

  @IsString()
  @IsNotEmpty()
  idempotencyKey!: string;
}
