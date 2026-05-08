# WebSocket Gateway Service — High-Level Design (HLD)

## 1. Overview

A stateless, horizontally-scalable realtime WebSocket gateway for a multi-region ride-hailing platform. This service is **completely independent** from the REST API service — it has no database connection, no ORM, and no direct HTTP communication with any other service. Its only data store is **Redis**.

### Scale Targets

| Metric | Target |
|---|---|
| Concurrent connections | 100k+ (drivers + riders) |
| Horizontal nodes | Unlimited (add nodes behind LB) |
| Location broadcast latency | < 100ms p99 |
| Event fanout | Zero global broadcasts |

---

## 2. System Context

```
┌────────────────────────────────────────────────────────────────────┐
│                        Client Layer                                 │
│                                                                    │
│   ┌──────────────┐         ┌──────────────┐                       │
│   │ Driver App   │         │  Rider App   │                       │
│   │ (Socket.IO)  │         │ (Socket.IO)  │                       │
│   └──────┬───────┘         └──────┬───────┘                       │
└──────────┼────────────────────────┼────────────────────────────────┘
           │ wss://                  │ wss://
           ▼                        ▼
┌────────────────────────────────────────────────────────────────────┐
│                     Load Balancer (L7)                              │
│              (WebSocket upgrade, optional sticky)                   │
└──────────────────────────────┬─────────────────────────────────────┘
                               │
┌──────────────────────────────┼─────────────────────────────────────┐
│                    WebSocket Gateway Cluster                        │
│                                                                    │
│  ┌────────────┐    ┌────────────┐    ┌────────────┐               │
│  │  Node 1    │    │  Node 2    │    │  Node N    │               │
│  │ (stateless)│    │ (stateless)│    │ (stateless)│               │
│  └─────┬──────┘    └─────┬──────┘    └─────┬──────┘               │
│        │                  │                  │                      │
│        └──────────────────┼──────────────────┘                     │
│                           │                                        │
└───────────────────────────┼────────────────────────────────────────┘
                            │
┌───────────────────────────┼────────────────────────────────────────┐
│                        Redis                                       │
│                                                                    │
│  ┌─────────────────┐  ┌──────────────┐  ┌───────────────────┐     │
│  │ Socket.IO       │  │  Pub/Sub     │  │  Key-Value Store  │     │
│  │ Adapter         │  │  Channels    │  │  (metadata, ACKs) │     │
│  └─────────────────┘  └──────────────┘  └───────────────────┘     │
│                                                                    │
└───────────────────────────┬────────────────────────────────────────┘
                            │
┌───────────────────────────┼────────────────────────────────────────┐
│                     API Service                                     │
│         (publishes events to Redis Pub/Sub channels)               │
└────────────────────────────────────────────────────────────────────┘
```

---

## 3. Design Decisions

### 3.1 Stateless Nodes

**Decision:** Every WebSocket node is stateless — zero in-process shared state.

**Rationale:**
- Nodes can be added/removed without coordination
- Any node can handle any connection
- No sticky sessions required (though recommended for performance)
- Crash recovery is instant — client reconnects to any node

**Trade-off:** Slightly higher Redis read latency vs. in-memory lookups. Acceptable because Redis is sub-millisecond for HASH/ZSET operations.

### 3.2 Redis as Single Data Store

**Decision:** No database. Redis is the only persistence layer for this service.

**Rationale:**
- WebSocket metadata is ephemeral (connection lifetime)
- Dispatch ACKs are short-lived (12s TTL)
- No need for ACID transactions or complex queries
- Redis provides sub-ms latency for the access patterns we need

**What we store:**
| Key | TTL | Purpose |
|---|---|---|
| `socket:{userId}` | 24h | Connection metadata |
| `dispatch:{rideId}:{driverId}:acked` | 12s | Delivery confirmation |

**What we read + write (shared with API):**
| Key | Type | Purpose |
|---|---|---|
| `rider:{riderId}:activeRides` | SET | Multi-ride tracking — read on connect (rejoin rooms), SREM on terminal events |

### 3.3 Redis Pub/Sub for Inter-Service Communication

**Decision:** API service communicates with WS service exclusively via Redis Pub/Sub. No HTTP, no gRPC, no message queue.

**Rationale:**
- Fire-and-forget semantics match realtime event delivery
- Sub-ms latency (same Redis instance)
- No connection pooling or circuit breakers needed
- All WS nodes receive the message simultaneously (fan-in at Redis, fan-out via adapter)

**Channels:**
| Channel | Publisher | Consumer |
|---|---|---|
| `ride-events` | API Service | WS Gateway |
| `location-events` | API Service | WS Gateway |
| `payment-events` | API Service | WS Gateway |

### 3.4 Socket.IO Redis Adapter

**Decision:** Use `@socket.io/redis-adapter` for cross-node room synchronization.

**Rationale:**
- When Node 1 emits to `ride:abc`, the adapter ensures sockets in that room on Node 2 and Node N also receive the event
- Zero application-level code needed for cross-node broadcasting
- Battle-tested at scale (used by companies with millions of concurrent connections)

### 3.5 Room-Targeted Events Only

**Decision:** Never broadcast globally. Every emit targets a specific room.

**Rationale:**
- With 100k connections, a global broadcast = 100k messages = network saturation
- Room-targeted events: typically 1-3 recipients per emit
- Reduces CPU, memory, and bandwidth by orders of magnitude

### 3.6 Correlation IDs

**Decision:** Every event payload includes a `correlationId` field, forwarded from the API service through to the client.

**Rationale:**
- End-to-end traceability: API request → Redis pub/sub → WS handler → socket emit → client
- Debugging: correlate client-reported issues with server logs
- Idempotency: clients can deduplicate events using correlationId
- Audit trail: every action is traceable across services

### 3.7 JWT Authentication at Handshake

**Decision:** Verify JWT in Socket.IO middleware (`io.use(...)`) — reject before any room join.

**Rationale:**
- Unauthenticated sockets never consume server resources
- Token contains `userId`, `role`, `region` — no additional DB lookup needed
- Proactive token refresh (TOKEN_EXPIRING warning) prevents abrupt disconnects

### 3.8 Location Broadcast Strategy

**Decision:** Only broadcast driver location when driver is `ON_TRIP`. Apply 2-second throttle per driver.

**Rationale:**
- An ONLINE driver not on a trip has no rider watching — broadcasting is waste
- 2s throttle: at 60km/h, a car moves ~33m in 2s — sufficient for map UX
- Throttle is per-node (in-memory Map) — acceptable because each driver has one socket on one node

---

## 4. Communication Flow

### 4.1 Ride Dispatch

```
API Service                    Redis                    WS Gateway                  Driver App
    │                            │                          │                          │
    │── publish(ride-events) ───▶│                          │                          │
    │   {event: NEW_RIDE_REQUEST │                          │                          │
    │    driverId, rideId,       │                          │                          │
    │    correlationId, payload} │                          │                          │
    │                            │── message ──────────────▶│                          │
    │                            │                          │── emit(NEW_RIDE_REQUEST)─▶│
    │                            │                          │   to driver:{driverId}    │
    │                            │                          │   with ACK callback       │
    │                            │                          │                          │
    │                            │                          │◀── ACK (within 3s) ──────│
    │                            │◀── SET dispatch:ack ─────│                          │
    │                            │    TTL=12s               │                          │
```

### 4.2 Ride Lifecycle

```
API Service                    Redis                    WS Gateway              Driver + Rider
    │                            │                          │                          │
    │── publish(ride-events) ───▶│                          │                          │
    │   {event: RIDE_ASSIGNED,   │                          │                          │
    │    driverId, riderId,      │                          │                          │
    │    rideId, correlationId}  │                          │                          │
    │                            │── message ──────────────▶│                          │
    │                            │                          │── join driver + rider ───▶│
    │                            │                          │   into ride:{rideId} room │
    │                            │                          │── emit(RIDE_ASSIGNED) ───▶│
    │                            │                          │   to ride:{rideId}        │
```

Note: A rider may be in multiple ride rooms simultaneously (up to 3 concurrent rides). All events include `rideId` for client-side disambiguation.

### 4.3 Location During Trip

```
API Service                    Redis                    WS Gateway                  Rider App
    │                            │                          │                          │
    │── publish(location-events)▶│                          │                          │
    │   {driverId, lat, lng,     │                          │                          │
    │    correlationId}          │                          │                          │
    │                            │── message ──────────────▶│                          │
    │                            │                          │── check driver:meta ─────▶│(Redis)
    │                            │                          │◀── status=ON_TRIP, rideId │
    │                            │                          │── throttle check (2s) ───│
    │                            │                          │── emit(DRIVER_LOCATION)──▶│
    │                            │                          │   to ride:{rideId}        │
```

---

## 5. Failure Modes

| Failure | Impact | Mitigation |
|---|---|---|
| WS node crash | Clients on that node disconnect | Auto-reconnect → rejoin rooms → resume |
| Redis down | All nodes lose adapter sync | Circuit breaker, reconnect with backoff |
| Driver disconnects mid-trip | Rider loses location updates | Emit DRIVER_DISCONNECTED_DURING_TRIP, driver reconnects and rejoins ride room |
| JWT expires | Socket disconnected | TOKEN_EXPIRING warning 60s before, RE_AUTH flow |
| Dispatch ACK timeout | Driver didn't receive request | Log with correlationId, API dispatch worker retries |

---

## 6. Scaling Strategy

### Horizontal Scaling

```
1 node  → ~10k connections (single process, event loop bound)
10 nodes → ~100k connections
N nodes  → ~N*10k connections
```

All nodes are identical. Add nodes behind the load balancer. Redis adapter handles the rest.

### Vertical Scaling (per node)

- Node.js single-threaded: ~10k concurrent WebSocket connections per process
- For more per-machine: run multiple processes with PM2/cluster mode
- Each process connects to Redis independently

### Redis Scaling

- Single Redis instance handles adapter + pub/sub + key-value for up to ~500k connections
- Beyond that: Redis Cluster for key-value, separate Redis for adapter

---

## 7. Multi-Region Deployment (Future)

```
Region A (Mumbai)              Region B (Delhi)
┌─────────────────┐           ┌─────────────────┐
│ WS Cluster A    │           │ WS Cluster B    │
│ Redis A         │           │ Redis B         │
└────────┬────────┘           └────────┬────────┘
         │                             │
         └─────────┬───────────────────┘
                   │
         ┌─────────┴─────────┐
         │  Redis Global      │
         │  (cross-region     │
         │   pub/sub only)    │
         └────────────────────┘
```

Each region has its own WS cluster + Redis. Cross-region events (rare) flow through a global Redis or message broker.

---

## 8. Technology Choices

| Component | Choice | Why |
|---|---|---|
| Runtime | Node.js | Event-loop model ideal for I/O-bound WebSocket workloads |
| Framework | NestJS | Structured DI, lifecycle hooks, WebSocket gateway decorators |
| WebSocket | Socket.IO | Rooms, namespaces, auto-reconnect, ACK callbacks, adapter ecosystem |
| Adapter | @socket.io/redis-adapter | Battle-tested cross-node room sync |
| Redis Client | ioredis | Cluster support, pipelining, Lua scripting |
| Auth | jsonwebtoken | Lightweight JWT verification, no external auth service call |
| Logging | NestJS Logger (Pino-ready) | Structured JSON logs with correlationId |
