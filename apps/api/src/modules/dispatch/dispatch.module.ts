import { Global, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { DispatchWorker } from './dispatch.worker';
import { PaymentWorker } from './payment.worker';

export const DISPATCH_QUEUE = 'dispatch-queue';
export const PAYMENT_QUEUE = 'payment-queue';

@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      useFactory: (config: ConfigService) => {
        const url = new URL(config.get<string>('redis.url')!);
        return {
          connection: {
            host: url.hostname,
            port: parseInt(url.port || '6379', 10),
            password: url.password || undefined,
            maxRetriesPerRequest: null,
          },
        };
      },
      inject: [ConfigService],
    }),
    BullModule.registerQueue(
      { name: DISPATCH_QUEUE },
      { name: PAYMENT_QUEUE }
    ),
  ],
  providers: [DispatchWorker, PaymentWorker],
  exports: [BullModule],
})
export class DispatchModule {}
