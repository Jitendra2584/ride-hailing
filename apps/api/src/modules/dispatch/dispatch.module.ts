import { Global, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { DispatchWorker } from './dispatch.worker';
import { PaymentWorker } from './payment.worker';
import { DISPATCH_QUEUE, PAYMENT_QUEUE } from './dispatch.constants';

export { DISPATCH_QUEUE, PAYMENT_QUEUE } from './dispatch.constants';

@Global()
@Module({
  imports: [
    ConfigModule,
    BullModule.forRootAsync({
      imports: [ConfigModule],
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
