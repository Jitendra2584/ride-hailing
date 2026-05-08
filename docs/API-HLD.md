# High-Level Design (HLD) — Ride-Hailing Platform

## 1. System Overview

A multi-region ride-hailing platform designed to handle:
- ~100k concurrent active drivers
- ~10k ride requests/min (~167 req/sec)
- ~200k location updates/sec
- p95 driver matching latency < 1 second

The system follows an **event-driven, Redis-first architecture** where real-time operations bypass the database entirely, and PostgreSQL serves only as the transactional source of truth for business records.

---

## 2. Architecture Diagram

```
┌──────────────────────────────────────────────────────────────────────┐
│                          CLIENT LAYER                                 │
│   ┌──────────┐    ┌──────────┐    ┌──────────┐                      │
│   │Rider App │    │Driver App│    │Admin Web │                       │
│   └────┬─────┘    └────┬─────┘    └────┬─────┘                      │
└────────┼───────────────┼───────────────┼─────────────────────────────┘
         │               │               │
         └───────────────┼───────────────┘
                         │ HTTPS
┌────────────────────────▼─────────────────────────────────────────────┐
│                      API GATEWAY / NGINX                              │
│  • TLS termination                                                   │
│  • JWT validation → extracts user ID → injects X-User-Id header      │
│  • Rate limiting (per-user, per-IP)                                  │
│  • Generates X-Correlation-ID if not present                         │
│  • Load balancing across API instances                               │
└────────────────────────┬─────────────────────────────────────────────┘
                         │
         ┌───────────────┼───────────────┐
         │               │               │
    ┌────▼────┐    ┌────▼────┐    ┌────▼────┐
    │  API-1  │    │  API-2  │    │  API-N  │   ← Stateless instances
    └────┬────┘    └────┬────┘    └────┬────┘
         │               │               │
         └───────────────┼───────────────┘
                         │
    ┌────────────────────┼────────────────────┐
    │                    │                    │
┌───▼──────────┐  ┌─────▼──────────┐  ┌─────▼──────────┐
│    Redis     │  │  PostgreSQL    │  │    BullMQ      │
│  (Cluster)   │  │                │  │  (on Redis)    │
│              │  │  ┌──────────┐  │  │                │
│ • ZSET pools │  │  │ PgBouncer│  │  │ • dispatch-q   │
│ • Pub/Sub    │  │  └────┬─────┘  │  │ • payment-q    │
│ • Locks      │  │       │        │  │                │
│ • Location   │  │  ┌────▼─────┐  │  └────────────────┘
│ • Surge      │  │  │ Primary  │  │
│              │  │  │ (writes) │  │
│              │  │  └──────────┘  │
│              │  │  ┌──────────┐  │
│              │  │  │ Replica  │  │
│              │  │  │ (reads)  │  │
│              │  │  └──────────┘  │
└──────────────┘  └────────────────┘

                         │
                         │ Redis Pub/Sub
                         ▼
              ┌─────────────────────┐
              │  WebSocket Service  │  (separate deployment)
              │  • Subscribes to    │
              │    ride-events      │
              │    location-events  │
              │  • Pushes to clients│
              └─────────────────────┘
```

---

## 3. Component Responsibilities

### 3.1 API Gateway (NGINX / AWS ALB)
| Responsibility | Rationale |
|---|---|
| JWT validation | Offloads crypto from app servers; single point of auth |
| Rate limiting | Protects backend from abuse; per-user and per-IP |
| Correlation ID injection | Ensures every request has a trace ID before hitting the app |
| Load balancing | Round-robin across stateless API instances |
| TLS termination | Centralizes certificate management |

**Design Decision**: Auth and rate-limiting are NOT in the application layer. This allows the API to remain thin, fast, and focused on business logic. Horizontal scaling doesn't multiply auth/rate-limit state.

### 3.2 API Server (NestJS)
| Responsibility | Rationale |
|---|---|
| Request validation | DTOs with class-validator ensure data integrity |
| Business orchestration | Coordinates Redis, PostgreSQL, and BullMQ |
| Correlation ID propagation | Threads trace ID through all downstream calls |
| Structured logging | Every log line includes correlationId for distributed tracing |

**Design Decision**: Fully stateless. No in-memory state, no sticky sessions. Any instance can handle any request. Enables zero-downtime deployments and auto-scaling.

### 3.3 Redis
| Responsibility | Rationale |
|---|---|
| Driver availability (ZSET) | O(log N) add/remove, O(log N + M) range queries |
| Location storage (HASH + TTL) | Ephemeral data, 30s TTL auto-cleans stale drivers |
| Distributed locks (SETNX) | Prevents race conditions in concurrent accept |
| Surge pricing (STRING) | Fast read on every ride request |
| Pub/Sub | Decouples API from WebSocket service |
| Candidate lists (LIST) | Ordered driver batches for retry logic |

**Design Decision**: Redis is the **single source of truth for real-time state**. PostgreSQL is never consulted during the hot path (dispatch, location, matching). This is what enables < 1s p95 matching.

### 3.4 PostgreSQL (via PgBouncer)
| Responsibility | Rationale |
|---|---|
| Ride records | Transactional source of truth for business events |
| Payment records | Audit trail with idempotency enforcement |
| Driver/user profiles | Rarely changing reference data |
| Read replica | Offloads GET queries from primary |

**Design Decision**: PgBouncer in transaction mode sits between API and PostgreSQL. This prevents connection exhaustion when scaling to N API instances (each with their own pool). Without PgBouncer, 10 instances × 10 connections = 100 connections to PG; with PgBouncer, the actual PG connections are bounded.

### 3.5 BullMQ
| Responsibility | Rationale |
|---|---|
| Dispatch orchestration | Async, non-blocking ride dispatch |
| Delayed retry jobs | Built-in delayed job support, no polling |
| Payment processing | Async PSP calls don't block API response |

**Design Decision**: Only 2 queues (dispatch + payment). Retry is a delayed job within dispatch-queue, not a separate queue. This reduces operational complexity and keeps related logic co-located.

### 3.6 WebSocket Service (separate deployment)
| Responsibility | Rationale |
|---|---|
| Real-time push to clients | Subscribes to Redis Pub/Sub channels |
| Connection management | Stateful by nature, scaled independently |

**Design Decision**: WebSocket is a separate service because it's stateful (holds connections) while the API is stateless. They communicate via Redis Pub/Sub, which is fire-and-forget and doesn't couple their lifecycles.

---

## 4. Key Design Decisions

### 4.1 Redis ZSET over SET for Driver Pools

**Decision**: Use ZSET with `last_active_timestamp` as score instead of a plain SET.

**Why**:
- ZREVRANGE returns most recently active drivers first → better UX (driver is likely still available)
- Stale drivers naturally sort to the bottom
- O(log N) for add/remove operations
- Enables future proximity-based scoring without architecture change

**Trade-off**: Slightly more memory than SET (~16 bytes per entry for the score). Negligible at 100k drivers.

### 4.2 Dual Distributed Lock on Accept

**Decision**: Acquire BOTH `driver:{id}:lock` AND `ride:{id}:lock` before accepting.

**Why**:
- `ride:{id}:lock` prevents two drivers accepting the same ride (race condition)
- `driver:{id}:lock` prevents one driver being assigned to two simultaneous rides (if they spam accept)
- Both must succeed; first writer wins on each

**Trade-off**: Two Redis round-trips instead of one. Acceptable given the correctness guarantee.

### 4.3 No DB Reads During Dispatch

**Decision**: The dispatch path (matching drivers to rides) reads ONLY from Redis.

**Why**:
- PostgreSQL round-trip is 1-5ms; Redis is 0.1-0.5ms
- At 10k rides/min, each reading 5 drivers = 50k DB reads/min avoided
- Redis ZSET is purpose-built for this access pattern

**Trade-off**: Redis and PostgreSQL can drift (driver marked ONLINE in Redis but OFFLINE in PG). Mitigated by TTL on location (30s) and explicit state transitions.

### 4.4 No DB Writes for Location

**Decision**: Location updates go to Redis HASH with 30s TTL. Never written to PostgreSQL.

**Why**:
- 200k updates/sec would overwhelm any relational database
- Location is ephemeral — only the latest matters
- 30s TTL auto-cleans stale entries (driver disconnected)
- If Redis restarts, drivers simply re-send location (self-healing)

**Trade-off**: No location history. If needed for analytics, a separate pipeline (Kafka → data lake) would handle it.

### 4.5 Region-Based Matching (No Geospatial)

**Decision**: Match drivers by region string (e.g., "mumbai-central") instead of geospatial queries.

**Why**:
- MVP simplicity — no PostGIS, no Redis GEO commands
- Regions are pre-defined business zones
- Sufficient for initial launch; geospatial can be layered later
- ZSET per region naturally partitions the driver pool

**Trade-off**: Less precise than radius-based matching. A driver 50m outside the region boundary won't be matched. Acceptable for MVP.

### 4.6 Correlation ID Everywhere

**Decision**: Every log line, BullMQ job payload, and Redis Pub/Sub message carries a `correlationId`.

**Why**:
- Distributed tracing across API → BullMQ worker → Redis Pub/Sub → WebSocket
- Debug production issues by grepping a single ID
- No external tracing infrastructure needed (Jaeger/Zipkin) for basic debugging

**Trade-off**: Slightly larger payloads. Negligible.

### 4.7 Idempotency on Payments

**Decision**: Unique constraint on `payments.idempotency_key`. Duplicate requests return the existing record.

**Why**:
- Network retries, client bugs, and load balancer retries can cause duplicate payment requests
- Without idempotency, a rider could be charged twice
- Database-level unique constraint is the strongest guarantee

**Trade-off**: Extra DB read on every payment request to check for existing key. Acceptable given payment volume is much lower than location updates.

### 4.8 Gateway-Terminated Auth

**Decision**: API trusts `X-User-Id` header injected by the gateway. No JWT validation in the app.

**Why**:
- JWT validation is CPU-intensive (crypto operations)
- Gateway does it once; N API instances don't repeat it
- Simplifies API code — no auth library, no key rotation logic
- Standard pattern in microservice architectures

**Trade-off**: If the gateway is bypassed, the API is unprotected. Mitigated by network policies (API not publicly accessible, only via gateway).

### 4.9 Multi-Ride Per Rider (Capped at 3)

**Decision**: Allow a single rider to have up to 3 concurrent active rides. Track active rides in a Redis SET (`rider:{riderId}:activeRides`).

**Why**:
- Real-world use case — booking for family members, scheduling rides for others
- DB schema already supports multiple rides per rider (no schema change needed)
- Redis SET provides O(1) add/remove/count operations
- Cap prevents abuse (surge gaming, dispatch queue flooding)

**Lifecycle**:
- `SADD` on ride creation (after DB insert, before dispatch)
- `SREM` on terminal states: `RIDE_ENDED`, `RIDE_CANCELLED`, `NO_DRIVER_FOUND`
- `SCARD` check at ride creation to enforce cap

**Trade-off**: Rider receives WebSocket events for multiple rides on the same connection. Client must disambiguate by `rideId` field (already present in every event payload).

---

## 5. Data Flow Diagrams

### 5.1 Ride Request Flow

```
Rider App → Gateway → API Server
                         │
                         ├─→ Redis: SCARD rider:{riderId}:activeRides (cap check ≤ 3)
                         ├─→ Redis: GET surge:{region}
                         ├─→ PostgreSQL: INSERT ride (REQUESTED)
                         ├─→ Redis: ZREVRANGE region:{region}:drivers
                         ├─→ Redis: RPUSH ride:{id}:candidateDrivers
                         ├─→ Redis: SET ride:{id}:retryCount = 0
                         ├─→ Redis: SADD rider:{riderId}:activeRides ride:{id}
                         └─→ BullMQ: dispatch-queue.add(DISPATCH)
                                      │
                                      ▼
                              Dispatch Worker
                                      │
                                      ├─→ Redis: PUBLISH ride-events (NEW_RIDE_REQUEST per driver)
                                      └─→ BullMQ: dispatch-queue.add(RETRY_CHECK, delay=10s)
```

### 5.2 Driver Accept Flow

```
Driver App → Gateway → API Server
                         │
                         ├─→ Redis: SETNX driver:{id}:lock (5s TTL)
                         ├─→ Redis: SETNX ride:{id}:lock (30s TTL)
                         ├─→ PostgreSQL: SELECT ride WHERE status=REQUESTED
                         ├─→ Redis: ZREM region:{region}:drivers (remove driver)
                         ├─→ Redis: HSET driver:{id}:meta {status: ON_TRIP}
                         ├─→ PostgreSQL: UPDATE drivers SET status=ON_TRIP
                         ├─→ PostgreSQL: UPDATE rides SET status=ACCEPTED, driver_id=X
                         ├─→ Redis: DEL driver:{id}:lock, ride:{id}:lock
                         └─→ Redis: PUBLISH ride-events (RIDE_ACCEPTED)
```

### 5.3 Location Update Flow

```
Driver App → Gateway → API Server
                         │
                         ├─→ Redis: HGETALL driver:{id}:location
                         │         (check threshold + region change)
                         │
                         ├─→ Redis: HSET driver:{id}:location (TTL 30s)
                         ├─→ Redis: ZADD region:{region}:drivers (update score)
                         └─→ Redis: PUBLISH location-events
                         
                         ❌ NO PostgreSQL interaction
```

---

## 6. Failure Modes & Mitigations

| Failure | Impact | Mitigation |
|---------|--------|------------|
| Redis down | No matching, no location | Redis Cluster with replicas; circuit breaker returns 503 |
| PostgreSQL down | No ride creation, no payments | PgBouncer queues connections; API returns 503 for write ops |
| API instance crash | In-flight requests lost | Stateless — other instances continue; BullMQ jobs are durable |
| BullMQ worker crash | Jobs stalled | BullMQ auto-retries stalled jobs; at-least-once delivery |
| Driver lock not released | Driver stuck | TTL (5s) auto-expires the lock |
| Ride lock not released | Ride stuck | TTL (30s) auto-expires the lock |
| Network partition (Redis ↔ PG) | State drift | TTLs self-heal; explicit state transitions reconcile |

---

## 7. Scalability Strategy

| Dimension | Strategy |
|-----------|----------|
| API compute | Horizontal scaling (add instances behind LB) |
| PostgreSQL writes | PgBouncer connection pooling; vertical scaling |
| PostgreSQL reads | Read replica(s); horizontal read scaling |
| Redis throughput | Redis Cluster (sharding by key prefix) |
| BullMQ throughput | Multiple worker instances consuming same queue |
| Region isolation | Separate ZSET per region; future: separate Redis per region |

---

## 8. Future Evolution Path

1. **Geospatial matching**: Replace region ZSET with Redis GEO commands or PostGIS
2. **Surge pricing engine**: Separate service computing supply/demand ratio per region
3. **Event sourcing**: Kafka for ride lifecycle events → analytics pipeline
4. **Multi-region deployment**: Region-local Redis + PostgreSQL with cross-region replication
5. **Driver ETA**: Integrate with mapping service for actual ETA instead of Haversine
6. **Fraud detection**: ML pipeline consuming ride-events from Redis Pub/Sub
7. **Configurable ride cap**: Per-user ride limits based on rider tier (e.g., premium riders get higher cap)
