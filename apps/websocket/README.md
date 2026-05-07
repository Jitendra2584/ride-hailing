# WebSocket Gateway Service

Production-grade, horizontally-scalable realtime WebSocket gateway for the ride-hailing platform.

**No database. Redis only. Stateless nodes.**

## Architecture

```
                    ┌─────────────────────────────────────┐
                    │          Load Balancer               │
                    │     (sticky sessions optional)       │
                    └──────────────┬──────────────────────┘
                                   │
          ┌────────────────────────┼────────────────────────┐
          │                        │                        │
┌─────────┴────────┐   ┌──────────┴───────┐   ┌───────────┴───────┐
│   WS Node 1      │   │   WS Node 2      │   │   WS Node N       │
│   (stateless)    │   │   (stateless)    │   │   (stateless)     │
└─────────┬────────┘   └──────────┬───────┘   └───────────┬───────┘
          │                        │                        │
          └────────────────────────┼────────────────────────┘
                                   │
                    ┌──────────────┴──────────────┐
                    │         Redis               │
                    │  • Socket.IO Adapter        │
                    │  • Pub/Sub channels         │
                    │  • Connection metadata      │
                    │  • Dispatch ACK tracking    │
                    └──────────────┬──────────────┘
                                   │
                    ┌──────────────┴──────────────┐
                    │       API Service           │
                    │  (publishes to Redis)       │
                    └─────────────────────────────┘
```

### Key Design Decisions

- **Zero global broadcasts** — every emit targets a specific room
- **Redis Adapter** — Socket.IO rooms sync across all nodes automatically
- **Redis Pub/Sub** — API → WS communication (no HTTP between services)
- **Correlation IDs** — forwarded in every payload for end-to-end traceability
- **Location throttle** — max 1 broadcast/driver/2sec (in-memory per node)
- **Token refresh** — proactive TOKEN_EXPIRING warning before disconnect

## Room Strategy

| Room Pattern | Assigned When | Purpose |
|---|---|---|
| `driver:{driverId}` | Driver connects | Target specific driver |
| `rider:{riderId}` | Rider connects | Target specific rider |
| `ride:{rideId}` | Ride assigned | All ride participants |
| `region:{region}` | Driver goes ONLINE | Region-level broadcasts |

## Redis Pub/Sub Channels

The API service publishes to these channels. This service consumes them.

| Channel | Payload |
|---|---|
| `ride-events` | `{ event, rideId, driverId?, riderId?, correlationId, payload }` |
| `location-events` | `{ driverId, lat, lng, region, correlationId }` |
| `payment-events` | `{ event, rideId, riderId, correlationId, payload }` |

### Publishing from API Service (example)

```typescript
// In your API service
await redis.publish('ride-events', JSON.stringify({
  event: 'NEW_RIDE_REQUEST',
  rideId: 'ride_abc',
  driverId: 'driver_77',
  correlationId: 'corr_xyz',
  payload: { pickup: { lat: 22.71, lng: 75.85 }, estimatedFare: 150 }
}));

await redis.publish('ride-events', JSON.stringify({
  event: 'RIDE_ASSIGNED',
  rideId: 'ride_abc',
  driverId: 'driver_77',
  riderId: 'rider_42',
  correlationId: 'corr_xyz',
  payload: {}
}));

await redis.publish('location-events', JSON.stringify({
  driverId: 'driver_77',
  lat: 22.7196,
  lng: 75.8577,
  region: 'indore-west',
  correlationId: 'corr_loc_1'
}));

await redis.publish('payment-events', JSON.stringify({
  event: 'PAYMENT_SUCCESS',
  rideId: 'ride_abc',
  riderId: 'rider_42',
  correlationId: 'corr_pay_1',
  payload: { amount: 150 }
}));
```

## Event Catalog

### Server → Client

| Event | Target Room | Payload |
|---|---|---|
| `NEW_RIDE_REQUEST` | `driver:{driverId}` | `{ rideId, pickup, estimatedFare, correlationId }` |
| `RIDE_ASSIGNED` | `ride:{rideId}` | `{ rideId, driverId, correlationId }` |
| `RIDE_ACCEPTED` | `ride:{rideId}` | `{ rideId, driverId, correlationId }` |
| `RIDE_STARTED` | `ride:{rideId}` | `{ rideId, startedAt, correlationId }` |
| `RIDE_ENDED` | `ride:{rideId}` | `{ rideId, actualFare, correlationId }` |
| `RIDE_CANCELLED` | `ride:{rideId}` | `{ rideId, reason, correlationId }` |
| `NO_DRIVER_FOUND` | `rider:{riderId}` | `{ rideId, correlationId }` |
| `DRIVER_LOCATION_UPDATED` | `ride:{rideId}` | `{ driverId, lat, lng, correlationId }` |
| `PAYMENT_SUCCESS` | `rider:{riderId}` | `{ rideId, amount, correlationId }` |
| `PAYMENT_FAILED` | `rider:{riderId}` | `{ rideId, reason, correlationId }` |
| `TOKEN_EXPIRING` | socket | `{ expiresInSec }` |
| `DRIVER_DISCONNECTED_DURING_TRIP` | `ride:{rideId}` | `{ rideId, driverId }` |

### Client → Server

| Event | Emitted By | Payload | Response |
|---|---|---|---|
| `DRIVER_ONLINE` | Driver | — | `DRIVER_ONLINE_ACK` |
| `DRIVER_OFFLINE` | Driver | — | `DRIVER_OFFLINE_ACK` |
| `DRIVER_ACK_RIDE` | Driver | `{ rideId, correlationId }` | `DRIVER_ACK_RIDE_ACK` |
| `RE_AUTH` | Any | `{ token }` | `RE_AUTH_SUCCESS` / `RE_AUTH_FAILED` |

## Redis Keys

### Owned by this service (read/write)

| Key | Type | TTL | Purpose |
|---|---|---|---|
| `socket:{userId}` | HASH | 24h | `{ socketId, role, region, connectedAt }` |
| `dispatch:{rideId}:{driverId}:acked` | STRING | 12s | Dispatch delivery confirmation |

### Read-only (owned by API service)

| Key | Type | Purpose |
|---|---|---|
| `driver:{id}:meta` | HASH | `{ status, rideId, region }` |
| `rider:{id}:meta` | HASH | `{ activeRideId }` |
| `region:{region}:drivers` | ZSET | Available drivers in region |

## Setup

```bash
# From monorepo root
pnpm install

# Copy env
cp apps/websocket/.env.example apps/websocket/.env
# Edit .env with your JWT_SECRET and REDIS_URL

# Ensure Redis is running
redis-server

# Run in development
pnpm --filter websocket dev
```

## Scaling

```bash
# Run multiple instances — they auto-sync via Redis adapter
PORT=3001 node dist/main.js
PORT=3002 node dist/main.js
PORT=3003 node dist/main.js
```

Put behind a load balancer. Sticky sessions are optional when using `transports: ['websocket']` only.

## JWT Token Structure

```json
{
  "sub": "user_123",
  "role": "DRIVER",
  "region": "indore-west",
  "iat": 1700000000,
  "exp": 1700086400
}
```

## Frontend Integration

### Driver Client

```typescript
import { io } from 'socket.io-client';

const socket = io('ws://localhost:3001', {
  transports: ['websocket'],
  auth: { token: 'driver-jwt-token' },
});

// Go online
socket.emit('DRIVER_ONLINE');

// Listen for ride requests
socket.on('NEW_RIDE_REQUEST', (data, ack) => {
  console.log('New ride:', data.rideId, 'correlationId:', data.correlationId);
  // Acknowledge receipt (for dispatch ACK tracking)
  ack?.('received');
  // Accept the ride
  socket.emit('DRIVER_ACK_RIDE', { rideId: data.rideId, correlationId: data.correlationId });
});

// Ride lifecycle
socket.on('RIDE_ASSIGNED', (data) => console.log('Assigned:', data));
socket.on('RIDE_STARTED', (data) => console.log('Started:', data));
socket.on('RIDE_ENDED', (data) => console.log('Ended:', data));

// Token refresh
socket.on('TOKEN_EXPIRING', () => {
  const newToken = refreshToken(); // your refresh logic
  socket.emit('RE_AUTH', { token: newToken });
});
socket.on('RE_AUTH_SUCCESS', () => console.log('Token refreshed'));

// Go offline
socket.emit('DRIVER_OFFLINE');
```

### Rider Client

```typescript
import { io } from 'socket.io-client';

const socket = io('ws://localhost:3001', {
  transports: ['websocket'],
  auth: { token: 'rider-jwt-token' },
});

// Ride updates (auto-joined to ride room by server on RIDE_ASSIGNED)
socket.on('RIDE_ASSIGNED', (data) => {
  console.log('Driver assigned:', data.driverId);
});

socket.on('DRIVER_LOCATION_UPDATED', (data) => {
  updateMapMarker(data.lat, data.lng);
});

socket.on('RIDE_STARTED', (data) => showTripStarted());
socket.on('RIDE_ENDED', (data) => showFareSummary(data.actualFare));
socket.on('RIDE_CANCELLED', (data) => showCancellation(data.reason));
socket.on('NO_DRIVER_FOUND', () => showNoDrivers());

socket.on('PAYMENT_SUCCESS', (data) => showPaymentConfirmation(data.amount));
socket.on('PAYMENT_FAILED', (data) => showPaymentError(data.reason));

socket.on('DRIVER_DISCONNECTED_DURING_TRIP', () => {
  showNotification('Driver connection lost. Attempting to reconnect...');
});

// Token refresh
socket.on('TOKEN_EXPIRING', () => {
  socket.emit('RE_AUTH', { token: getNewToken() });
});
```

## Connection Lifecycle

```
Client connects
  → JWT verified in middleware
  → Join personal room (driver:{id} or rider:{id})
  → Store socket:{userId} in Redis
  → If DRIVER + ONLINE: join region room, add to region ZSET
  → If active ride exists: rejoin ride:{rideId} room
  → Schedule TOKEN_EXPIRING timer

Client disconnects
  → Delete socket:{userId} from Redis
  → If DRIVER + ON_TRIP: emit DRIVER_DISCONNECTED_DURING_TRIP to ride room
  → If DRIVER + ONLINE: remove from region ZSET
  → Clear all timers
  → Socket.IO auto-leaves all rooms
```

## Dispatch Flow

```
API publishes to ride-events: { event: 'NEW_RIDE_REQUEST', driverId, rideId, ... }
  → WS service receives via pub/sub
  → Emits NEW_RIDE_REQUEST to driver:{driverId} room with Socket.IO ACK callback
  → If ACK received within 3s: set dispatch:{rideId}:{driverId}:acked in Redis
  → If ACK timeout: log warning (API dispatch worker handles retries)
```
