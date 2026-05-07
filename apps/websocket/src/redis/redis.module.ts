import { Global, Module } from '@nestjs/common';
import { RedisService } from './redis.service';
import { PubSubService } from './pubsub.service';

@Global()
@Module({
  providers: [RedisService, PubSubService],
  exports: [RedisService, PubSubService],
})
export class RedisModule {}
