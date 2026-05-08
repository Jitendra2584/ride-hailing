# Low-Level Design (LLD) — Ride-Hailing Platform

## 1. Module Architecture

```
src/
├── common/                          # Cross-cutting concerns
│   ├── config/env.config.ts         # Typed env config with defaults
│   ├── filters/exception.filter.ts  # Global error handler + correlationId
│   ├── interceptors/logging.interceptor.ts  # Request/response logging
│   └── middleware/
│       ├── correlation-id.middleware.ts  # Injects/extracts X-Correlation-ID
│       └── auth.middleware.ts           # Trusts gateway X-User-Id
│
├── database/
│   └── database.module.ts           # Primary (write) + Read Replica connections
│
├── redis/
│   ├── redis.module.ts              # ioredis connection provider
│   └── redis.service.ts             # All Redis operations (ZSET, HASH, lock, pub/sub)
│
├── modules/
│   ├── rides/                       # Ride lifecycle
│   │   ├── dto/create-ride.dto.ts
│   │   ├── rides.controller.ts
│   │   ├── rides.service.ts         # Business logic
│   │   ├── rides.repository.ts      # DB operations only
│   │   └── rides.module.ts
│   │
│   ├── drivers/                     # Driver operations
│   │   ├── dto/driver.dto.ts
│   │   ├── drivers.controller.ts
│   │   ├── drivers.service.ts
│   │   ├── drivers.repository.ts
│   │   └── drivers.module.ts
│   │
│   ├── trips/                       # Trip lifecycle
│   │   ├── trips.controller.ts
│   │   ├── trips.service.ts
│   │   ├── trips.repository.ts
│   │   └── trips.module.ts
│   │
│   ├── payments/                    # Payment processing
│   │   ├── dto/create-payment.dto.ts
│   │   ├── payments.controller.ts
│   │   ├── payments.service.ts
│   │   ├── payments.repository.ts
│   │   └── payments.module.ts
│   │
│   └── dispatch/                    # BullMQ queues + workers
│       ├── dispatch.module.ts       # Queue registration (Global)
│       ├── dispatch.worker.ts       # DISPATCH + RETRY_CHECK processor
│       └── payment.worker.ts        # PROCESS_PAYMENT + REFUND processor
│
├── app.module.ts                    # Root module, middleware config
├── app.controller.ts                # /health endpoint
└── main.ts                          # Bootstrap, global pipes/filters
```

### Design Pattern: Service/Repository Separation

```
Controller → Service → Repository → Database
                ↓
            RedisService
                ↓
            BullMQ Queue
```

- **Controller**: HTTP concerns only (request parsing, response formatting)
- **Service**: Business logic, orchestration, validation rules
- **Repository**: Pure data access (SQL queries via Drizzle ORM)
- **RedisService**: All Redis operations behind a typed interface

**Why**: Testability (mock repository in service tests), single responsibility, and the ability to swap data stores without touching business logic.

---

## 2. Database Design (Drizzle ORM)

### 2.1 Schema

```sql
-- Enums
CREATE TYPE ride_status AS ENUM (
  'REQUESTED', 'ASSIGNED', 'ACCEPTED', 'STARTED', 'ENDED', 'CANCELLED', 'NO_DRIVER_FOUND'
);
CREATE TYPE driver_status AS ENUM ('ONLINE', 'OFFLINE', 'ON_TRIP');
CREATE TYPE payment_method AS ENUM ('ONLINE', 'CASH');
CREATE TYPE payment_status AS ENUM ('PENDING', 'COMPLETED', 'FAILED', 'REFUNDED', 'COLLECTED_BY_DRIVER');
CREATE TYPE trip_status AS ENUM ('STARTED', 'ENDED', 'CANCELLED');

-- Tables
CREATE TABLE users (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL,
  email       TEXT NOT NULL UNIQUE,
  phone       TEXT NOT NULL,
  created_at  TIMESTAMP DEFAULT now() NOT NULL
);

CREATE TABLE drivers (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id),
  status      driver_status DEFAULT 'OFFLINE' NOT NULL,
  region      TEXT,
  rating      REAL DEFAULT 5.0,
  created_at  TIMESTAMP DEFAULT now() NOT NULL
);

CREATE TABLE rides (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id          UUID NOT NULL REFERENCES users(id),
  driver_id         UUID REFERENCES drivers(id),
  region            TEXT NOT NULL,
  status            ride_status DEFAULT 'REQUESTED' NOT NULL,
  surge_multiplier  NUMERIC DEFAULT '1.0' NOT NULL,
  estimated_fare    NUMERIC NOT NULL,
  pickup_lat        NUMERIC NOT NULL,
  pickup_lng        NUMERIC NOT NULL,
  dropoff_lat       NUMERIC NOT NULL,
  dropoff_lng       NUMERIC NOT NULL,
  created_at        TIMESTAMP DEFAULT now() NOT NULL,
  updated_at        TIMESTAMP DEFAULT now() NOT NULL
);

CREATE TABLE trips (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id     UUID NOT NULL UNIQUE REFERENCES rides(id),
  started_at  TIMESTAMP DEFAULT now() NOT NULL,
  ended_at    TIMESTAMP,
  actual_fare NUMERIC,
  distance_km NUMERIC,
  status      trip_status DEFAULT 'STARTED' NOT NULL
);

CREATE TABLE payments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_id         UUID NOT NULL REFERENCES rides(id),
  type            payment_method NOT NULL,
  status          payment_status DEFAULT 'PENDING' NOT NULL,
  amount          NUMERIC NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  psp_reference   TEXT,
  created_at      TIMESTAMP DEFAULT now() NOT NULL
);
```

### 2.2 Index Strategy

| Index | Columns | Purpose |
|-------|---------|---------|
| `idx_rides_region_status` | (region, status) | Dispatch queries: find REQUESTED rides in a region |
| `idx_rides_created_at` | (created_at) | Time-range queries, pagination |
| `idx_rides_rider_id` | (rider_id) | Rider's ride history |
| `idx_rides_driver_id` | (driver_id) | Driver's ride history |
| `idx_drivers_status` | (status) | Admin queries: count online drivers |
| `idx_payments_status` | (status) | Payment reconciliation |
| `idx_payments_idempotency_key` | (idempotency_key) UNIQUE | Fast idempotency lookup |

**Design Decision**: Composite index `(region, status)` on rides enables the query `WHERE region = X AND status = 'REQUESTED'` to use a single index scan. Column order matters — region first because it has higher cardinality.

### 2.3 Connection Strategy

```
API Instance ──→ PgBouncer (transaction mode) ──→ PostgreSQL Primary (writes)
API Instance ──→ PgBouncer (transaction mode) ──→ PostgreSQL Replica (reads)
```

- **Pool size per instance**: 10 connections (configurable)
- **PgBouncer mode**: Transaction (releases connection after each transaction)
- **Why PgBouncer**: 10 API instances × 10 connections = 100 app-side connections, but PgBouncer multiplexes them into ~20 actual PG connections

---

## 3. Redis Data Structures — Detailed Design

### 3.1 Region Driver Pool (ZSET)

```
Key:    region:{region}:drivers
Type:   Sorted Set
Score:  Unix timestamp (milliseconds) of last activity
Member: driver UUID
```

**Operations**:
```
ZADD   region:mumbai-central:drivers 1719000000000 "driver-uuid-1"   # Add/update
ZREM   region:mumbai-central:drivers "driver-uuid-1"                  # Remove
ZREVRANGE region:mumbai-central:drivers 0 49                          # Top 50 most recent
ZCARD  region:mumbai-central:drivers                                  # Count for surge calc
```

**Why ZSET over SET**:
- SET gives random order → might dispatch to a driver who went idle 5 minutes ago
- ZSET with timestamp score → most recently active drivers first → higher acceptance rate
- ZREVRANGE is O(log N + M) where M is batch size (5) — effectively O(log N) for our use case

**Why ZSET over GEO**:
- GEO requires lat/lng on every query → more complex
- Region-based is sufficient for MVP
- ZSET is simpler to reason about for retry logic

### 3.2 Driver Location (HASH + TTL)

```
Key:    driver:{id}:location
Type:   Hash
TTL:    30 seconds
Fields: { lat, lng, region, timestamp }
```

**Operations**:
```
HSET    driver:abc:location lat "19.076" lng "72.877" region "mumbai-central" timestamp "1719000000000"
EXPIRE  driver:abc:location 30
HGETALL driver:abc:location
```

**Why HASH over STRING(JSON)**:
- HGETALL returns structured data without JSON.parse overhead
- Can read individual fields with HGET if needed
- Slightly more memory-efficient for small field counts

**Why 30s TTL**:
- If a driver disconnects, their location auto-expires
- No cleanup job needed
- Driver app sends location every 5-10s → TTL refreshes naturally
- If TTL expires → driver is effectively "stale" and won't be in ZSET (separate cleanup or accept that ZSET entry exists but location is gone)

### 3.3 Distributed Lock (STRING + SETNX)

```
Key:    driver:{id}:lock  OR  ride:{id}:lock
Type:   String
Value:  The entity that holds the lock (rideId or driverId)
TTL:    5s (driver lock) or 30s (ride lock)
```

**Acquire**:
```
SET driver:abc:lock "ride-123" EX 5 NX
→ "OK" (acquired) or nil (already held)
```

**Release (Lua script for atomicity)**:
```lua
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
```

**Why Lua for release**: Prevents releasing a lock you don't own. Without Lua, a race condition exists:
1. Process A checks value → matches
2. Lock expires (TTL)
3. Process B acquires lock
4. Process A deletes lock (wrong! It's B's lock now)

**Why different TTLs**:
- Driver lock (5s): Short operation, if it hangs, auto-release quickly
- Ride lock (30s): Longer because the accept flow involves multiple DB writes

### 3.4 Ride Candidate List (LIST)

```
Key:    ride:{id}:candidateDrivers
Type:   List
TTL:    300s (5 minutes)
```

**Operations**:
```
DEL     ride:xyz:candidateDrivers
RPUSH   ride:xyz:candidateDrivers "d1" "d2" "d3" ... "d50"
EXPIRE  ride:xyz:candidateDrivers 300
LRANGE  ride:xyz:candidateDrivers 0 -1    # Get all
```

**Why LIST over SET**:
- Order matters — drivers are pre-sorted by recency from ZREVRANGE
- Batch slicing: `candidates[batch*5 : batch*5+5]` maps to list indices
- LIST preserves insertion order; SET does not

### 3.5 Pub/Sub Channels

| Channel | Publisher | Subscriber | Payload |
|---------|-----------|------------|---------|
| `ride-events` | Dispatch worker, API | WebSocket service | `{ event, rideId, driverId, riderId, correlationId }` |
| `location-events` | API (location endpoint) | WebSocket service | `{ driverId, lat, lng, region, correlationId }` |

### 3.6 Rider Active Rides (SET)

```
Key:    rider:{riderId}:activeRides
Type:   Set
Members: ride UUIDs
```

**Operations**:
```
SCARD   rider:42:activeRides                    # Count (cap check)
SADD    rider:42:activeRides "ride-uuid-1"      # Add on ride creation
SREM    rider:42:activeRides "ride-uuid-1"      # Remove on terminal state
SMEMBERS rider:42:activeRides                   # Get all (for reconnect)
```

**Why SET**:
- O(1) for SADD, SREM, SCARD — no overhead on hot path
- No duplicates — idempotent adds
- SMEMBERS for reconnect (rejoin all ride rooms)
- No TTL needed — explicit removal on terminal states ensures cleanup

**Cap enforcement**:
```typescript
const count = await redis.scard(`rider:${riderId}:activeRides`);
if (count >= MAX_ACTIVE_RIDES_PER_RIDER) throw BadRequestException;
```

**Cleanup triggers** (ride removed from SET):
- `RIDE_ENDED` — trip completed
- `RIDE_CANCELLED` — rider or driver cancelled
- `NO_DRIVER_FOUND` — dispatch exhausted all retries

**Why Pub/Sub over Streams**:
- Fire-and-forget semantics are acceptable (if WS service is down, events are lost)
- No need for consumer groups or message persistence
- Lower latency than Streams
- If durability is needed later, switch to Redis Streams or Kafka

---

## 4. BullMQ Queue Design — Detailed

### 4.1 Queue Topology

```
dispatch-queue
├── Job: DISPATCH        (immediate)
└── Job: RETRY_CHECK     (delayed by 10s)

payment-queue
├── Job: PROCESS_PAYMENT (immediate)
└── Job: REFUND          (immediate)
```

**Why 2 queues, not 4**:
- Retry is a deferred dispatch, not a different concern → same queue
- Notification is handled by Redis Pub/Sub directly → no queue needed
- Fewer queues = fewer workers to manage = simpler operations

### 4.2 Dispatch Job Schema

```typescript
interface DispatchJobData {
  type: 'DISPATCH' | 'RETRY_CHECK';
  rideId: string;
  region: string;
  batchNumber: number;           // 0, 1, 2, ...
  candidateDriverIds?: string[]; // Only for DISPATCH type
  correlationId: string;
}
```

### 4.3 Dispatch Flow (State Machine)

```
                    ┌─────────────────┐
                    │  DISPATCH job    │
                    │  batch #0       │
                    └────────┬────────┘
                             │
                    Publish NEW_RIDE_REQUEST
                    to each candidate driver
                             │
                    Schedule RETRY_CHECK
                    (delay = 10s)
                             │
                             ▼
                    ┌─────────────────┐
                    │  RETRY_CHECK    │  (fires after 10s)
                    │  batch #0       │
                    └────────┬────────┘
                             │
                    Check ride.status
                             │
              ┌──────────────┼──────────────┐
              │              │              │
         ACCEPTED       REQUESTED      REQUESTED
         (no-op)     retryCount < max  retryCount >= max
              │              │              │
              ▼              ▼              ▼
           DONE      DISPATCH job     Mark ride
                     batch #1         NO_DRIVER_FOUND
                             │         + SREM from
                             ▼         rider activeRides
                    (cycle repeats)
```

### 4.4 Payment Job Schema

```typescript
interface PaymentJobData {
  type: 'PROCESS_PAYMENT' | 'REFUND';
  paymentId: string;
  rideId: string;
  riderId: string;
  method: 'ONLINE' | 'CASH';
  amount: string;
  correlationId: string;
}
```

### 4.5 Worker Concurrency

```
Dispatch Worker: concurrency = 10 (default)
Payment Worker:  concurrency = 5  (PSP calls are slower)
```

Multiple worker instances can consume the same queue — BullMQ handles distribution.

---

## 5. API Endpoint Design — Detailed

### 5.1 Request/Response Contracts

#### POST /v1/rides

**Request**:
```json
{
  "region": "mumbai-central",
  "pickupLat": 19.076,
  "pickupLng": 72.877,
  "dropoffLat": 19.1,
  "dropoffLng": 72.9,
  "paymentMethod": "ONLINE"
}
```
Headers: `X-User-Id: rider-uuid`, `X-Correlation-ID: corr-123`

**Response** (201):
```json
{
  "id": "ride-uuid",
  "riderId": "rider-uuid",
  "region": "mumbai-central",
  "status": "REQUESTED",
  "estimatedFare": "156.80",
  "surgeMultiplier": "1.2",
  "pickupLat": "19.076",
  "pickupLng": "72.877",
  "dropoffLat": "19.1",
  "dropoffLng": "72.9",
  "createdAt": "2024-06-22T10:00:00.000Z"
}
```

**Error** (400 — ride cap exceeded):
```json
{
  "statusCode": 400,
  "message": "Maximum 3 concurrent rides allowed",
  "correlationId": "corr-123",
  "timestamp": "2024-06-22T10:00:00.000Z"
}
```

#### GET /v1/rides/active

**Response** (200):
```json
[
  {
    "id": "ride-uuid-1",
    "riderId": "rider-uuid",
    "status": "ACCEPTED",
    "estimatedFare": "156.80",
    ...
  },
  {
    "id": "ride-uuid-2",
    "riderId": "rider-uuid",
    "status": "REQUESTED",
    "estimatedFare": "220.00",
    ...
  }
]
```

#### POST /v1/drivers/:id/accept

**Request**:
```json
{
  "rideId": "ride-uuid"
}
```

**Response** (200):
```json
{
  "rideId": "ride-uuid",
  "driverId": "driver-uuid",
  "status": "ACCEPTED"
}
```

**Error** (409 Conflict):
```json
{
  "statusCode": 409,
  "message": "Ride already accepted by another driver",
  "correlationId": "corr-123",
  "timestamp": "2024-06-22T10:00:01.000Z"
}
```

#### POST /v1/drivers/:id/location

**Request**:
```json
{
  "lat": 19.076,
  "lng": 72.877,
  "region": "mumbai-central"
}
```

**Response** (200):
```json
{ "updated": true }
```
or
```json
{ "skipped": true }
```

#### POST /v1/drivers/:id/status

**Request**:
```json
{
  "status": "ONLINE",
  "region": "mumbai-central"
}
```

**Response** (200):
```json
{
  "driverId": "driver-uuid",
  "status": "ONLINE"
}
```

#### POST /v1/payments

**Request**:
```json
{
  "rideId": "ride-uuid",
  "amount": "156.80",
  "type": "ONLINE",
  "idempotencyKey": "pay_ride-uuid_1719000000"
}
```

**Response** (201 or 200 if idempotent):
```json
{
  "id": "payment-uuid",
  "rideId": "ride-uuid",
  "type": "ONLINE",
  "status": "PENDING",
  "amount": "156.80",
  "idempotencyKey": "pay_ride-uuid_1719000000",
  "createdAt": "2024-06-22T10:05:00.000Z"
}
```

### 5.2 Error Response Schema

All errors follow a consistent format:
```json
{
  "statusCode": 400,
  "message": "Validation failed" | ["field must be a string"],
  "correlationId": "corr-123",
  "timestamp": "2024-06-22T10:00:00.000Z"
}
```

---

## 6. Middleware Pipeline

```
Request
  │
  ▼
CorrelationIdMiddleware
  │  • Extracts X-Correlation-ID from header (or generates UUID)
  │  • Attaches to req.correlationId
  │  • Sets response header
  ▼
AuthMiddleware (only for /v1/* routes)
  │  • Extracts X-User-Id from header
  │  • Throws 401 if missing
  │  • Attaches to req.userId
  ▼
ValidationPipe (global)
  │  • Validates DTO with class-validator
  │  • Strips unknown properties (whitelist: true)
  │  • Throws 400 with field-level errors
  ▼
Controller → Service → Repository
  │
  ▼
LoggingInterceptor
  │  • Logs { correlationId, method, url, responseTimeMs }
  ▼
GlobalExceptionFilter (on error)
  │  • Catches all exceptions
  │  • Formats consistent error response with correlationId
  ▼
Response
```

---

## 7. Concurrency & Race Condition Analysis

### 7.1 Two Drivers Accept Same Ride

```
Driver A: SETNX ride:123:lock "driverA" → OK ✓
Driver B: SETNX ride:123:lock "driverB" → nil ✗ (409 Conflict)
```

Only one SETNX succeeds (Redis is single-threaded). Driver B gets a 409 immediately.

### 7.2 One Driver Accepts Two Rides Simultaneously

```
Ride X: SETNX driver:A:lock "rideX" → OK ✓
Ride Y: SETNX driver:A:lock "rideY" → nil ✗ (409 Conflict)
```

The driver lock prevents this. Even if the driver's app sends two accept requests in parallel.

### 7.3 Retry Fires After Accept

```
t=0s:  DISPATCH batch #0 (drivers 1-5)
t=5s:  Driver 3 accepts → ride status = ACCEPTED
t=10s: RETRY_CHECK fires → reads ride.status = ACCEPTED → no-op (discards job)
```

The retry worker always checks ride status before acting. If already accepted, it's a no-op.

### 7.4 Duplicate Payment Request

```
Request 1: SELECT WHERE idempotency_key = 'X' → null → INSERT → return payment
Request 2: SELECT WHERE idempotency_key = 'X' → found → return existing payment
```

Even if both hit simultaneously and the SELECT returns null for both:
- The INSERT has a UNIQUE constraint on `idempotency_key`
- One will succeed, the other will get a DB unique violation error
- The service catches this and returns the existing record

### 7.5 Location Update During Region Change

```
t=0: Driver in region A, location update with region B
     1. ZREM region:A:drivers driverX
     2. ZADD region:B:drivers driverX
     3. HSET driver:X:location {region: B}
```

If the process crashes between step 1 and 2, the driver is in neither ZSET. This is acceptable because:
- The driver's next location update (5-10s later) will re-add them
- The 30s TTL on location means they'll be considered stale anyway

---

## 8. Fare Calculation Algorithm

```typescript
estimatedFare = (BASE_FARE + distanceKm × PER_KM_RATE) × surgeMultiplier

// Constants (MVP)
BASE_FARE = 80      // INR
PER_KM_RATE = 12    // INR/km

// Distance: Haversine formula
distanceKm = haversine(pickupLat, pickupLng, dropoffLat, dropoffLng)

// Surge: from Redis, defaults to 1.0 on cache miss
surgeMultiplier = Redis.GET("surge:{region}") || 1.0
```

**Why store surge on ride record**: The surge at time of booking is what the rider agreed to. If surge changes during the trip, the rider shouldn't be charged more. Storing it on the ride record freezes the price.

---

## 9. Movement Threshold Algorithm

```typescript
// Haversine distance in meters
function haversineMeters(lat1, lng1, lat2, lng2): number {
  const R = 6371000; // Earth radius in meters
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = sin(dLat/2)² + cos(toRad(lat1)) × cos(toRad(lat2)) × sin(dLng/2)²;
  return R × 2 × atan2(√a, √(1-a));
}

// Skip update if:
// 1. Same region AND
// 2. Distance < THRESHOLD (default 100m)
if (currentRegion === newRegion && haversineMeters(curr, new) < 100) {
  return { skipped: true };
}
```

**Why 100m threshold**: At 200k updates/sec, many are from stationary drivers (waiting at a stand). Filtering these reduces Redis writes by ~60-70% without affecting matching quality.

---

## 10. Configuration Design

```typescript
// src/common/config/env.config.ts
export const envConfig = () => ({
  port: parseInt(process.env.PORT || '3001', 10),
  database: {
    url: process.env.DATABASE_URL,        // PgBouncer → Primary
    readUrl: process.env.DATABASE_READ_URL, // PgBouncer → Replica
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
```

All config is injected via NestJS ConfigModule. No hardcoded values in business logic. Every tunable parameter is environment-driven.

---

## 11. Logging Strategy

Every log line includes:
```json
{
  "correlationId": "abc-123",
  "rideId": "ride-456",        // when applicable
  "driverId": "driver-789",   // when applicable
  "method": "POST",
  "url": "/v1/rides",
  "ms": 45
}
```

**Log levels**:
- `LOG`: Business events (ride created, accepted, ended)
- `WARN`: Degraded state (no drivers available, lock contention)
- `ERROR`: Unhandled exceptions (with stack trace)
- `DEBUG`: Redis operations, queue job details (disabled in production)

**Correlation ID flow**:
```
HTTP Request (correlationId in header)
  → Service logs (correlationId in structured log)
    → BullMQ job (correlationId in job.data)
      → Worker logs (correlationId from job.data)
        → Redis Pub/Sub (correlationId in message payload)
          → WebSocket service logs (correlationId from message)
```

This enables end-to-end tracing of a single ride request across all services by grepping one ID.
