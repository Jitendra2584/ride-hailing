# Ride-Hailing API Server

Production-grade, horizontally scalable REST API for a multi-region ride-hailing platform.

## Architecture

```
                    ┌────────────────────────┐
                    │   API Gateway / NGINX  │
                    │  • JWT termination     │
                    │  • Rate limiting       │
                    │  • X-User-Id injection │
                    │  • X-Correlation-ID    │
                    └───────────┬────────────┘
                                │
              ┌─────────────────▼─────────────────┐
              │      NestJS API (Stateless)        │
              │  • N horizontal instances          │
              │  • Correlation ID in every log,    │
              │    queue job, and pub/sub message   │
              └──┬────────────────┬────────────┬──┘
                 │                │            │
    ┌────────────▼────┐   ┌──────▼──────┐  ┌──▼────────────┐
    │     Redis        │   │ PostgreSQL  │  │    BullMQ     │
    │  • ZSET drivers  │   │  Primary    │  │  2 queues:    │
    │  • Pub/Sub events│   │  (writes)   │  │  • dispatch   │
    │  • Locks         │   │  + Read     │  │  • payment    │
    │  • Surge pricing │   │  Replica    │  │               │
    │  • Location HASH │   │  (reads)    │  │  Delayed jobs │
    └─────────────────┘   └─────────────┘  └───────────────┘
```

## Scale Targets

| Metric | Target |
|--------|--------|
| Active drivers | ~100k |
| Ride requests | ~10k/min |
| Location updates | ~200k/sec |
| Driver matching p95 | < 1 sec |

## Design Principles

- **Auth & rate-limiting at gateway** — API trusts `X-User-Id` header
- **Correlation ID** (`X-Correlation-ID`) threaded through logs, queue jobs, Redis pub/sub
- **Redis ZSET** for driver pools (scored by last-active timestamp, ZREVRANGE for most-recent-first)
- **Dual distributed lock** on accept: `driver:{id}:lock` + `ride:{id}:lock`
- **2 BullMQ queues only**: dispatch-queue (DISPATCH + RETRY_CHECK), payment-queue
- **No notification queue** — workers publish directly to Redis Pub/Sub
- **Read replica** for all GET endpoints
- **PgBouncer** in transaction mode as connection proxy
- **Zero DB writes** for location telemetry (Redis HASH with 30s TTL)
- **Zero DB reads** during dispatch path (Redis ZSET + LIST)
- **Idempotency** on payments via unique constraint

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | /health | Health check |
| POST | /v1/rides | Create ride request |
| GET | /v1/rides/:id | Get ride details (read replica) |
| POST | /v1/drivers/:id/location | Update driver location (Redis only) |
| POST | /v1/drivers/:id/accept | Accept ride (dual lock) |
| POST | /v1/drivers/:id/status | Toggle ONLINE/OFFLINE |
| POST | /v1/trips/:id/start | Start trip |
| POST | /v1/trips/:id/end | End trip, trigger payment |
| POST | /v1/payments | Create/confirm payment |

## Core Business Flows

### Ride Request (POST /v1/rides)

1. Fetch surge multiplier from Redis (`surge:{region}`) — cache miss defaults to 1.0x
2. Compute estimated fare (base + distance × rate × surge)
3. Persist ride in PostgreSQL with status `REQUESTED`
4. Fetch available drivers from Redis ZSET `region:{region}:drivers` (ZREVRANGE, most recently active first)
5. Store candidate list in Redis: `ride:{id}:candidateDrivers`
6. Initialize `ride:{id}:retryCount = 0`
7. Enqueue DISPATCH job to dispatch-queue with first batch of 5 drivers

### Driver Accept (POST /v1/drivers/:id/accept)

1. Acquire `driver:{id}:lock` (SETNX, TTL 5s) — prevents one driver assigned to two rides
2. Acquire `ride:{id}:lock` (SETNX, TTL 30s) — prevents two drivers accepting same ride
3. Both locks must succeed; first writer wins
4. Transition driver: ONLINE → ON_TRIP (remove from ZSET, update meta + PostgreSQL)
5. Update ride: REQUESTED → ACCEPTED
6. Release both locks
7. Publish `RIDE_ACCEPTED` event to Redis Pub/Sub

### Dispatch & Retry (dispatch-queue)

- **DISPATCH job**: Publishes `NEW_RIDE_REQUEST` to Redis Pub/Sub for each candidate driver, schedules delayed RETRY_CHECK (10s)
- **RETRY_CHECK job**: If ride still REQUESTED → increment retry count → if exhausted (default 3) mark `NO_DRIVER_FOUND` → else dispatch next batch of 5

### Location Update (POST /v1/drivers/:id/location)

1. Read last known location from Redis HASH
2. Skip if same region AND movement < threshold (100m Haversine)
3. If passes: store in Redis HASH (TTL 30s), update ZSET score, publish to `location-events` channel
4. **Never writes to PostgreSQL**

### Trip End (POST /v1/trips/:id/end)

1. Compute actual fare using stored surge multiplier (not re-fetched)
2. Update trip status to ENDED
3. Transition driver: ON_TRIP → ONLINE (re-add to ZSET)
4. Enqueue payment job
5. Publish `RIDE_ENDED` event

### Payments (POST /v1/payments)

- **ONLINE**: Idempotency check → persist with status PENDING → enqueue PSP simulation
- **CASH**: Idempotency check → persist with status COLLECTED_BY_DRIVER → no async processing

## Driver State Machine

```
OFFLINE ──→ ONLINE ──→ ON_TRIP ──→ ONLINE
   ↑                                  │
   └──────────────────────────────────┘
                (goes offline)
```

State transitions update both PostgreSQL (`drivers.status`) and Redis (`driver:{id}:meta` + ZSET membership).

## Redis Key Design

| Key | Type | TTL | Purpose |
|-----|------|-----|---------|
| `region:{region}:drivers` | ZSET | — | driverId → last_active_timestamp |
| `driver:{id}:location` | HASH | 30s | { lat, lng, region, timestamp } |
| `driver:{id}:meta` | HASH | — | { status, region } |
| `driver:{id}:lock` | STRING | 5s | SETNX lock for driver assignment |
| `surge:{region}` | STRING | — | float multiplier (e.g. "1.5") |
| `ride:{id}:lock` | STRING | 30s | SETNX lock for ride acceptance |
| `ride:{id}:retryCount` | STRING | 5min | integer counter |
| `ride:{id}:candidateDrivers` | LIST | 5min | ordered driver IDs |
| `dispatch:{rideId}:{driverId}:acked` | STRING | 12s | driver ACK tracking |

## BullMQ Queues

| Queue | Job Name | Delay | Purpose |
|-------|----------|-------|---------|
| dispatch-queue | DISPATCH | 0 | Send ride to candidate drivers |
| dispatch-queue | RETRY_CHECK | 10s | Check acceptance, retry or exhaust |
| payment-queue | PROCESS_PAYMENT | 0 | PSP call / cash confirmation |
| payment-queue | REFUND | 0 | Refund on NO_DRIVER_FOUND |

## Database Schema

```
users          — id, name, phone, email, created_at
drivers        — id, user_id (FK), status, region, rating, created_at
rides          — id, rider_id, driver_id, region, status, surge_multiplier,
                 estimated_fare, pickup_lat/lng, dropoff_lat/lng, created_at, updated_at
trips          — id, ride_id, started_at, ended_at, actual_fare, distance_km, status
payments       — id, ride_id, type, status, amount, idempotency_key (unique), psp_reference, created_at
```

**Indexes**: `rides(region, status)`, `rides(created_at)`, `rides(rider_id)`, `rides(driver_id)`, `drivers(status)`, `payments(status)`, `payments(idempotency_key)`

## Project Structure

```
src/
  common/
    config/             — typed environment config
    filters/            — global exception filter (includes correlationId)
    interceptors/       — request logging with correlationId
    middleware/         — correlation-id injection, auth (trusts gateway)
  database/
    database.module.ts  — primary (writes) + read replica connections
  redis/
    redis.module.ts     — ioredis connection
    redis.service.ts    — ZSET, HASH, lock, pub/sub helpers
  modules/
    rides/              — controller, service, repository, dto
    drivers/            — controller, service, repository, dto
    trips/              — controller, service, repository
    payments/           — controller, service, repository, dto
    dispatch/
      dispatch.module.ts   — BullMQ queue registration
      dispatch.worker.ts   — DISPATCH + RETRY_CHECK consumer
      payment.worker.ts    — PROCESS_PAYMENT + REFUND consumer
  app.module.ts
  app.controller.ts     — /health
  main.ts
```

## Environment Variables

```env
DATABASE_URL=postgresql://user:pass@pgbouncer:5432/ridehailing?pgbouncer=true
DATABASE_READ_URL=postgresql://user:pass@pg-replica:5432/ridehailing
DATABASE_POOL_SIZE=10
REDIS_URL=redis://localhost:6379
PORT=3001
NODE_ENV=development

DISPATCH_MAX_RETRIES=3
DISPATCH_RETRY_DELAY_MS=10000
LOCATION_MOVEMENT_THRESHOLD_METERS=100
```

## Getting Started

```bash
# Install dependencies
pnpm install

# Apply database schema
cd packages/database && pnpm db:push

# Seed test data (users, drivers, Redis ZSET entries, surge multipliers)
cd packages/database && pnpm db:seed

# Start API server
cd apps/api && pnpm dev
```

## Scalability Guarantees

| Concern | Solution |
|---------|----------|
| Connection exhaustion | PgBouncer in transaction mode |
| Read scaling | PostgreSQL read replica for GET endpoints |
| Horizontal API scaling | Stateless — all state in Redis/PG/BullMQ |
| Location write throughput | Redis-only (no DB), 30s TTL |
| Dispatch latency | Redis ZSET + BullMQ, zero DB reads |
| Double-assignment | Dual distributed lock (driver + ride) |
| Payment correctness | Idempotency key unique constraint |
| Distributed tracing | Correlation ID in every log, job, and pub/sub message |
| Retry orchestration | BullMQ delayed jobs (not polling) |
| Region partitioning | Separate ZSET per region |
