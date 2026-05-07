import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * In-memory per-node throttle for location broadcasts.
 * Max 1 broadcast per driver per LOCATION_BROADCAST_THROTTLE_MS.
 * This is intentionally NOT cross-node — acceptable at this granularity
 * since each node only broadcasts to its own connected sockets via rooms.
 */
@Injectable()
export class LocationThrottleService {
  private readonly logger = new Logger(LocationThrottleService.name);
  private readonly lastBroadcast = new Map<string, number>();
  private readonly throttleMs: number;

  constructor(private readonly configService: ConfigService) {
    this.throttleMs = this.configService.get<number>('locationBroadcastThrottleMs', 2000);
  }

  shouldBroadcast(driverId: string): boolean {
    const now = Date.now();
    const last = this.lastBroadcast.get(driverId);

    if (last && (now - last) < this.throttleMs) {
      return false;
    }

    this.lastBroadcast.set(driverId, now);
    return true;
  }

  clear(driverId: string) {
    this.lastBroadcast.delete(driverId);
  }
}
