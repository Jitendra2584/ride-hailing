export const config = () => ({
  port: parseInt(process.env.PORT || '3001', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
  jwtSecret: process.env.JWT_SECRET || '',
  socket: {
    pingTimeout: parseInt(process.env.SOCKET_PING_TIMEOUT || '20000', 10),
    pingInterval: parseInt(process.env.SOCKET_PING_INTERVAL || '10000', 10),
  },
  tokenRefreshWarnSec: parseInt(process.env.TOKEN_REFRESH_WARN_SEC || '60', 10),
  locationBroadcastThrottleMs: parseInt(process.env.LOCATION_BROADCAST_THROTTLE_MS || '2000', 10),
});

export type AppConfig = ReturnType<typeof config>;
