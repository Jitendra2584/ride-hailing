# WebSocket Gateway Service — Low-Level Design (LLD)

## 1. Project Structure

```
apps/websocket/src/
├── config/
│   └── index.ts                    # Typed env config loader
├── gateways/
│   └── ride.gateway.ts             # Socket.IO gateway (client ↔ server events)
├── handlers/
│   ├── ride-events.handler.ts      # Consumes ride-events pub/sub channel
│   ├── location-events.handler.ts  # Consumes location-events pub/sub channel
│   └── payment-events.handler.ts   # Consumes payment-events pub/sub channel
├── middleware/
│   └── socket-auth.middleware.ts   # JWT verification + token refresh lifecycle
├── redis/
│   ├── redis.module.ts             # Global Redis module
│   ├── redis.service.ts            # ioredis client + key operations
│   ├── redis-adapter.setup.ts      # Socket.IO Redis adapter (IoAdapter subclass)
│   └── pubsub.service.ts           # Redis subscriber → EventEmitter bridge
├── services/
│   ├── room.service.ts             # Room naming + join/leave operations
│   ├── connection.service.ts       # Connect/disconnect lifecycle
│   ├── ack-tracker.service.ts      # Dispatch ACK with timeout
│   └── location-throttle.service.ts # Per-driver 2s broadcast throttle
├── app.module.ts                   # Root module wiring
└── main.ts                         # Bootstrap + adapter setup + shutdown hooks
```

---

## 2. Module Dependency Graph

```
main.ts
  └── AppModule
        ├── ConfigModule (global)
        ├── RedisModule (global)
        │     ├── RedisService
        │     └── PubSubService
        ├── RideGateway
        │     ├── ConnectionService
        │     │     ├── RedisService
        │     │     └── RoomService
        │     ├── RoomService
        │     └── RedisService
        ├── RideEventsHandler
        │     ├── PubSubService
        │     ├── RoomService
        │     └── AckTrackerService
        │           ├── RedisService
        │           └── RoomService
        ├── LocationEventsHandler
        │     ├── PubSubService
        │     ├── RedisService
        │     ├── RoomService
        │     └── LocationThrottleService
        └── PaymentEventsHandler
              ├── PubSubService
              └── RoomService
```

---

## 3. Redis Connection Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    Per WS Node                           │
│                                                         │
│  ┌─────────────────┐   Purpose                         │
│  │ client (ioredis) │   GET/SET/HSET/ZADD operations   │
│  ├─────────────────┤                                   │
│  │ adapterPub      │   Socket.IO adapter publish       │
│  ├─────────────────┤                                   │
│  │ adapterSub      │   Socket.IO adapter subscribe     │
│  ├─────────────────┤                                   │
│  │ subscriber      │   App-level pub/sub (3 channels)  │
│  └─────────────────┘                                   │
│                                                         │
│  Total: 4 Redis connections per node                    │
└─────────────────────────────────────────────────────────┘
```

**Why 4 connections?**
- ioredis in subscribe mode cannot execute commands — dedicated connections required
- Socket.IO adapter needs its own pub/sub pair (isolated from app pub/sub)
- App pub/sub subscriber is separate to avoid interference with adapter

---

## 4. Socket Authentication — Detailed Flow

```
Client                          Middleware                         Redis
  │                                │                                │
  │── connect(auth: {token}) ─────▶│                                │
  │                                │── jwt.verify(token, secret) ──▶│
  │                                │                                │
  │                                │◀── { sub, role, region, exp } ─│
  │                                │                                │
  │                                │── validate: sub, role, region  │
  │                                │   present?                     │
  │                                │                                │
  │                                │── calculate warnAtMs:          │
  │                                │   (exp*1000 - now) - 60000     │
  │                                │                                │
  │                                │── setTimeout(warnAtMs) ────────│
  │                                │   → emit TOKEN_EXPIRING        │
  │                                │   → setTimeout(60s)            │
  │                                │     → disconnect if no RE_AUTH │
  │                                │                                │
  │◀── connection accepted ────────│                                │
```

### Token Refresh Sequence

```
Server                          Client
  │                                │
  │── TOKEN_EXPIRING ─────────────▶│  (60s before exp)
  │   { expiresInSec: 60 }        │
  │                                │── refresh token via API ──▶
  │                                │◀── new JWT ───────────────
  │◀── RE_AUTH { token } ──────────│
  │                                │
  │── jwt.verify(newToken) ────────│
  │── update socket.data.exp ──────│
  │── reschedule timer ────────────│
  │── RE_AUTH_SUCCESS ────────────▶│
  │                                │
```

**Edge case:** If RE_AUTH fails (invalid new token), emit `RE_AUTH_FAILED` and disconnect.

---

## 5. Room Management — Detailed Logic

### Room Naming Convention

```typescript
driverRoom(driverId: string)  → `driver:${driverId}`   // e.g. driver:77
riderRoom(riderId: string)    → `rider:${riderId}`     // e.g. rider:42
rideRoom(rideId: string)      → `ride:${rideId}`       // e.g. ride:ride_abc
regionRoom(region: string)    → `region:${region}`     // e.g. region:indore-west
```

### Room Assignment Matrix

| Event | Room Action |
|---|---|
| Driver connects | JOIN `driver:{id}` |
| Rider connects | JOIN `rider:{id}` |
| DRIVER_ONLINE | JOIN `region:{region}` |
| DRIVER_OFFLINE | LEAVE `region:{region}` |
| RIDE_ASSIGNED (from pub/sub) | JOIN driver + rider into `ride:{rideId}` |
| RIDE_ENDED / RIDE_CANCELLED | LEAVE driver + rider from `ride:{rideId}`, SREM from rider activeRides |
| NO_DRIVER_FOUND | SREM from rider activeRides |
| Disconnect | Auto-leave all (Socket.IO built-in) |
| Reconnect (rider) | SMEMBERS `rider:{id}:activeRides` → rejoin ALL active ride rooms |
| Reconnect (driver) + active ride | Rejoin `ride:{rideId}` |

### Cross-Node Room Join

When the ride-events handler receives `RIDE_ASSIGNED`, it needs to join sockets that may be on different nodes:

```typescript
// This works cross-node because of the Redis adapter
// server.in(room).socketsJoin(targetRoom) propagates via adapter
server.in('driver:77').socketsJoin('ride:ride_abc');
server.in('rider:42').socketsJoin('ride:ride_abc');
```

---

## 6. Connection Lifecycle — State Machine

```
                    ┌──────────────┐
                    │  CONNECTING  │
                    └──────┬───────┘
                           │ JWT valid
                           ▼
                    ┌──────────────┐
            ┌──────│  CONNECTED   │──────┐
            │      └──────┬───────┘      │
            │             │              │
     DRIVER_ONLINE   (rider just        disconnect
            │         listens)           │
            ▼                            ▼
     ┌──────────────┐            ┌──────────────┐
     │   IN_REGION  │            │ DISCONNECTED │
     └──────┬───────┘            └──────────────┘
            │                            ▲
     RIDE_ASSIGNED                       │
            │                     DRIVER_OFFLINE
            ▼                     or disconnect
     ┌──────────────┐                   │
     │   ON_TRIP    │───────────────────┘
     └──────────────┘    RIDE_ENDED
```

### Connect Handler (connection.service.ts)

```
1. joinPersonalRoom(socket)           → driver:{id} or rider:{id}
2. redis.setSocketMeta(userId, ...)   → socket:{userId} HASH with TTL
3. IF role=DRIVER:
   a. redis.getDriverMeta(userId)     → check current state
   b. IF status=ONLINE or ON_TRIP:
      - roomService.joinRegion(socket)
      - redis.addDriverToRegion(region, userId)
   c. IF status=ON_TRIP && rideId:
      - roomService.joinRideRoom(server, userId, 'DRIVER', rideId)
4. IF role=RIDER:
   a. redis.smembers(`rider:{userId}:activeRides`)  → get ALL active ride IDs
   b. FOR EACH rideId in activeRides:
      - roomService.joinRideRoom(server, userId, 'RIDER', rideId)
```

### Disconnect Handler (connection.service.ts)

```
1. redis.deleteSocketMeta(userId)     → remove socket:{userId}
2. IF role=DRIVER:
   a. redis.getDriverMeta(userId)     → check state
   b. IF status=ON_TRIP && rideId:
      - emit DRIVER_DISCONNECTED_DURING_TRIP to ride:{rideId}
      - do NOT remove from region ZSET (still on trip)
   c. ELSE:
      - redis.removeDriverFromRegion(region, userId)
3. Clear token expiry timer
4. (Socket.IO auto-leaves all rooms)
```

---

## 7. Pub/Sub Message Processing

### PubSubService Architecture

```
Redis subscriber connection
        │
        │── on('message', channel, rawMessage)
        │
        ├── JSON.parse(rawMessage)
        │
        └── EventEmitter.emit(channel, parsedPayload)
                │
                ├── RideEventsHandler.onModuleInit()
                │     └── pubsub.on('ride-events', handler)
                │
                ├── LocationEventsHandler.onModuleInit()
                │     └── pubsub.on('location-events', handler)
                │
                └── PaymentEventsHandler.onModuleInit()
                      └── pubsub.on('payment-events', handler)
```

### Server Reference Injection

Handlers need the Socket.IO `Server` instance to emit events. Since handlers are initialized before the gateway's `afterInit`, we use a deferred pattern:

```typescript
// app.module.ts — onModuleInit
onModuleInit() {
  setTimeout(() => {
    const server = this.rideGateway.server;
    this.rideEventsHandler.setServer(server);
    this.locationEventsHandler.setServer(server);
    this.paymentEventsHandler.setServer(server);
  }, 0);
}
```

**Why setTimeout(0)?** NestJS lifecycle: `onModuleInit` runs before `afterInit` on gateways. The `setTimeout(0)` defers to next tick, by which time the gateway's `@WebSocketServer()` decorator has populated the server reference.

---

## 8. Ride Events Handler — Event Routing Table

```typescript
switch (event) {
  case 'NEW_RIDE_REQUEST':
    // Target: driver:{driverId} with ACK tracking
    ackTracker.emitWithAck(server, driverId, rideId, payload, correlationId);
    break;

  case 'RIDE_ASSIGNED':
    // Action: join both into ride room, then emit
    roomService.joinRideRoom(server, driverId, 'DRIVER', rideId);
    roomService.joinRideRoom(server, riderId, 'RIDER', rideId);
    server.to(`ride:${rideId}`).emit('RIDE_ASSIGNED', {...});
    break;

  case 'RIDE_ACCEPTED':
    server.to(`ride:${rideId}`).emit('RIDE_ACCEPTED', {...});
    break;

  case 'RIDE_STARTED':
    server.to(`ride:${rideId}`).emit('RIDE_STARTED', {...});
    break;

  case 'RIDE_ENDED':
    server.to(`ride:${rideId}`).emit('RIDE_ENDED', {...});
    // Cleanup: leave ride room + remove from rider's active rides
    roomService.leaveRideRoom(server, driverId, 'DRIVER', rideId);
    roomService.leaveRideRoom(server, riderId, 'RIDER', rideId);
    redis.srem(`rider:${riderId}:activeRides`, rideId);
    break;

  case 'RIDE_CANCELLED':
    server.to(`ride:${rideId}`).emit('RIDE_CANCELLED', {...});
    roomService.leaveRideRoom(server, driverId, 'DRIVER', rideId);
    roomService.leaveRideRoom(server, riderId, 'RIDER', rideId);
    redis.srem(`rider:${riderId}:activeRides`, rideId);
    break;

  case 'NO_DRIVER_FOUND':
    server.to(`rider:${riderId}`).emit('NO_DRIVER_FOUND', {...});
    redis.srem(`rider:${riderId}:activeRides`, rideId);
    break;
}
```

---

## 9. Dispatch ACK Tracking — Detailed Flow

```
RideEventsHandler                AckTrackerService              Redis              Driver Socket
      │                                │                          │                      │
      │── emitWithAck(driverId, ...) ─▶│                          │                      │
      │                                │                          │                      │
      │                                │── server.to(driver:77)   │                      │
      │                                │   .timeout(3000)         │                      │
      │                                │   .emit('NEW_RIDE_REQUEST', payload, callback)──▶│
      │                                │                          │                      │
      │                                │                          │              ┌───────┤
      │                                │                          │              │ Client│
      │                                │                          │              │ calls │
      │                                │                          │              │ ack() │
      │                                │                          │              └───┬───┘
      │                                │                          │                  │
      │                                │◀── callback(null, ['received']) ────────────┘
      │                                │                          │
      │                                │── SET dispatch:ride_abc:  │
      │                                │   77:acked = '1'         │
      │                                │   EX 12                  │
      │                                │─────────────────────────▶│
      │                                │                          │
```

**Timeout path:** If callback doesn't fire within 3s:
- Log warning with `{ correlationId, rideId, driverId }`
- Do NOT retry — the API dispatch worker owns retry logic
- The API service checks `dispatch:{rideId}:{driverId}:acked` to know if delivery succeeded

---

## 10. Location Broadcast — Throttle Implementation

```typescript
// LocationThrottleService — in-memory per node
private readonly lastBroadcast = new Map<string, number>();
private readonly throttleMs = 2000; // from config

shouldBroadcast(driverId: string): boolean {
  const now = Date.now();
  const last = this.lastBroadcast.get(driverId);
  if (last && (now - last) < this.throttleMs) return false;
  this.lastBroadcast.set(driverId, now);
  return true;
}
```

**Why in-memory (not Redis)?**
- Each driver has exactly 1 socket on exactly 1 node
- Location events from pub/sub are received by ALL nodes, but only the node with the driver's ride room sockets needs to broadcast
- The Redis adapter ensures the emit reaches the correct node — throttle on the emitting node is sufficient
- Avoids a Redis round-trip per location update (would add ~1ms latency × thousands of drivers)

**Memory impact:** Map entry = ~100 bytes. 100k drivers = ~10MB. Negligible.

### Location Handler Decision Tree

```
location-events message received
  │
  ├── redis.getDriverMeta(driverId)
  │     │
  │     ├── status !== 'ON_TRIP' → DISCARD (no rider watching)
  │     │
  │     └── status === 'ON_TRIP' && rideId exists
  │           │
  │           ├── throttle.shouldBroadcast(driverId)
  │           │     │
  │           │     ├── false (< 2s since last) → DISCARD
  │           │     │
  │           │     └── true
  │           │           │
  │           │           └── server.to(ride:{rideId}).emit('DRIVER_LOCATION_UPDATED', ...)
  │           │
  │           └── (broadcast sent)
```

---

## 11. Redis Key Design — Complete Reference

### Keys Written by This Service

```
┌─────────────────────────────────────────────────────────────────────┐
│ Key Pattern                        │ Type   │ TTL  │ Fields         │
├─────────────────────────────────────────────────────────────────────┤
│ socket:{userId}                    │ HASH   │ 24h  │ socketId       │
│                                    │        │      │ role           │
│                                    │        │      │ region         │
│                                    │        │      │ connectedAt    │
├─────────────────────────────────────────────────────────────────────┤
│ dispatch:{rideId}:{driverId}:acked │ STRING │ 12s  │ "1"            │
└─────────────────────────────────────────────────────────────────────┘
```

### Keys Read by This Service (Owned by API)

```
┌─────────────────────────────────────────────────────────────────────┐
│ Key Pattern                        │ Type   │ Fields               │
├─────────────────────────────────────────────────────────────────────┤
│ driver:{id}:meta                   │ HASH   │ status (ONLINE,      │
│                                    │        │   ON_TRIP, OFFLINE)  │
│                                    │        │ rideId               │
│                                    │        │ region               │
├─────────────────────────────────────────────────────────────────────┤
│ rider:{id}:activeRides             │ SET    │ members = ride UUIDs │
│                                    │        │ (up to 3 concurrent) │
├─────────────────────────────────────────────────────────────────────┤
│ region:{region}:drivers            │ ZSET   │ score=timestamp      │
│                                    │        │ member=driverId      │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 12. Error Handling Strategy

| Error | Location | Handling |
|---|---|---|
| JWT verification fails | Middleware | Reject connection with error code |
| Redis connection lost | RedisService | ioredis auto-reconnect with backoff |
| Pub/Sub message parse fails | PubSubService | Log error, skip message |
| Driver meta not found in Redis | LocationEventsHandler | Skip broadcast (driver not tracked) |
| Socket.IO ACK timeout | AckTrackerService | Log warning, don't retry |
| Unknown event type | RideEventsHandler | Log warning, skip |

---

## 13. Graceful Shutdown Sequence

```
SIGTERM received
  │
  ├── app.enableShutdownHooks() triggers NestJS shutdown
  │
  ├── OnModuleDestroy hooks fire:
  │     ├── RedisService.onModuleDestroy()
  │     │     └── quit all 3 Redis connections
  │     └── PubSubService.onModuleDestroy()
  │           └── quit subscriber connection
  │
  ├── Socket.IO server stops accepting new connections
  │
  ├── Existing connections drain (in-flight emits complete)
  │
  └── Process exits
```

---

## 14. Payload Schemas

### Pub/Sub Channel: `ride-events`

```typescript
interface RideEventMessage {
  event: 'NEW_RIDE_REQUEST' | 'RIDE_ASSIGNED' | 'RIDE_ACCEPTED' |
         'RIDE_STARTED' | 'RIDE_ENDED' | 'RIDE_CANCELLED' | 'NO_DRIVER_FOUND';
  rideId: string;
  driverId?: string;    // required for NEW_RIDE_REQUEST, RIDE_ASSIGNED
  riderId?: string;     // required for RIDE_ASSIGNED, NO_DRIVER_FOUND
  correlationId: string;
  payload?: {
    pickup?: { lat: number; lng: number; address?: string };
    dropoff?: { lat: number; lng: number; address?: string };
    estimatedFare?: number;
    actualFare?: number;
    reason?: string;
    startedAt?: number;
  };
}
```

### Pub/Sub Channel: `location-events`

```typescript
interface LocationEventMessage {
  driverId: string;
  lat: number;
  lng: number;
  region: string;
  correlationId: string;
}
```

### Pub/Sub Channel: `payment-events`

```typescript
interface PaymentEventMessage {
  event: 'PAYMENT_SUCCESS' | 'PAYMENT_FAILED';
  rideId: string;
  riderId: string;
  correlationId: string;
  payload?: {
    amount?: number;
    reason?: string;
  };
}
```

---

## 15. Performance Characteristics

| Operation | Latency | Notes |
|---|---|---|
| JWT verify | ~0.5ms | CPU-bound, synchronous |
| Redis HSET (socket meta) | ~0.3ms | Network round-trip |
| Redis HGETALL (driver meta) | ~0.3ms | Network round-trip |
| Pub/Sub message → handler | ~0.1ms | In-process EventEmitter |
| Socket.IO emit (same node) | ~0.05ms | In-memory |
| Socket.IO emit (cross-node via adapter) | ~1ms | Redis pub/sub round-trip |
| Location throttle check | ~0.001ms | In-memory Map lookup |

### Memory Usage Per Node (estimated)

| Component | Per Connection | At 10k connections |
|---|---|---|
| Socket.IO socket object | ~10KB | ~100MB |
| Location throttle Map entry | ~100B | ~1MB |
| Redis connections (4) | ~1MB total | ~1MB |
| Node.js base | ~50MB | ~50MB |
| **Total** | | **~152MB** |

---

## 16. Logging Strategy

Every log line includes:
- `correlationId` (when available from event payload)
- `socketId` (when in connection context)
- `userId` and `role` (when authenticated)

```typescript
// Example log output
{
  "level": "debug",
  "msg": "Dispatch ACK received",
  "correlationId": "corr_xyz_123",
  "rideId": "ride_abc",
  "driverId": "77",
  "timestamp": "2024-01-15T10:30:00.000Z"
}
```

---

## 17. Configuration Reference

| Env Variable | Default | Purpose |
|---|---|---|
| `REDIS_URL` | `redis://localhost:6379` | Redis connection string |
| `JWT_SECRET` | — | JWT signing secret (required) |
| `PORT` | `3001` | HTTP/WS listen port |
| `SOCKET_PING_TIMEOUT` | `20000` | Socket.IO ping timeout (ms) |
| `SOCKET_PING_INTERVAL` | `10000` | Socket.IO ping interval (ms) |
| `TOKEN_REFRESH_WARN_SEC` | `60` | Seconds before exp to warn client |
| `LOCATION_BROADCAST_THROTTLE_MS` | `2000` | Min interval between location broadcasts per driver |
