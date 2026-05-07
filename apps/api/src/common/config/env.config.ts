export const envConfig = () => ({
  port: parseInt(process.env.PORT || '3001', 10),
  database: {
    url: process.env.DATABASE_URL!,
    readUrl: process.env.DATABASE_READ_URL || process.env.DATABASE_URL!,
    poolSize: parseInt(process.env.DATABASE_POOL_SIZE || '10', 10),
  },
  redis: {
    url: process.env.REDIS_URL || 'redis://localhost:6379',
  },
  dispatch: {
    maxRetries: parseInt(process.env.DISPATCH_MAX_RETRIES || '3', 10),
    retryDelayMs: parseInt(process.env.DISPATCH_RETRY_DELAY_MS || '10000', 10),
    batchSize: 5,
  },
  location: {
    thresholdMeters: parseInt(process.env.LOCATION_MOVEMENT_THRESHOLD_METERS || '100', 10),
  },
});

export type AppConfig = ReturnType<typeof envConfig>;
