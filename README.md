> ⚡ **Built entirely in 1 day as an assessment** — Full backend with complete business logic, real-time WebSocket infrastructure, distributed queue orchestration, and scalable architecture. Frontend is minimal given the time constraint.

# Ride-Hailing Platform

A production-grade, horizontally-scalable, multi-region ride-hailing platform built with an event-driven, Redis-first architecture.

## Scale Targets

| Metric | Target |
|---|---|
| Active drivers | ~100k concurrent |
| Ride requests | ~10k/min |
| Location updates | ~200k/sec |
| Driver matching p95 | < 1 sec |
| WebSocket connections | 100k+ |
| Location broadcast latency | < 100ms p99 |

## Architecture Overview

```
┌──────────────┐     ┌──────────────┐
│  Rider App   │     │  Driver App  │
└──────┬───────┘     └──────┬───────┘
       │ HTTPS + WSS         │ WSS + HTTPS
       ▼                     ▼
┌─────────────────────────────────────┐
│         API Gateway / NGINX         │
│  JWT • Rate Limit • Correlation ID  │
└──────────┬──────────────┬───────────┘
           │              │
    ┌──────▼──────┐  ┌───▼────────────┐
    │  API Server │  │ WebSocket GW   │
    │  (NestJS)   │  │ (Socket.IO)    │
    │  Stateless  │  │ Stateless      │
    └──┬───┬───┬──┘  └───────┬────────┘
       │   │   │              │
       ▼   ▼   ▼              ▼
┌────────┐ ┌────────┐  ┌──────────┐
│ Redis  │ │Postgres│  │  Redis   │
│ ZSET   │ │Primary │  │ Adapter  │
│ Pub/Sub│ │+Replica│  │ Pub/Sub  │
│ Locks  │ └────────┘  └──────────┘
└────────┘
     ▲
     │ BullMQ
┌────┴───────────┐
│ dispatch-queue │
│ payment-queue  │
└────────────────┘
```

Both riders and drivers maintain persistent WebSocket connections to the gateway:
- **Drivers** — receive dispatch requests, send ACKs, emit online/offline status
- **Riders** — receive ride updates, live driver location, payment notifications

## Monorepo Structure

```
├── apps/
│   ├── api/          — REST API server (NestJS, BullMQ, PostgreSQL, Redis)
│   └── websocket/    — Realtime WebSocket gateway (Socket.IO, Redis-only)
├── packages/
│   ├── database/     — Drizzle ORM schema, migrations, seeds
│   ├── eslint-config/
│   ├── typescript-config/
│   └── ui/
└── docs/             — Architecture design documents
```

## Services

### API Server

Production-grade REST API handling ride lifecycle, driver matching, payments, and dispatch orchestration. Uses PostgreSQL for persistence, Redis for real-time state, and BullMQ for async job processing.

- [API Server README](apps/api/README.md) — Endpoints, business flows, Redis key design, queue architecture, setup instructions

### WebSocket Gateway

Stateless, horizontally-scalable realtime push service. No database — Redis only. Delivers ride events, location updates, and payment notifications to connected clients via Socket.IO rooms.

- [WebSocket Gateway README](apps/websocket/README.md) — Event catalog, room strategy, pub/sub channels, frontend integration examples

## Design Documents

| Document | Description |
|---|---|
| [API High-Level Design](docs/API-HLD.md) | System architecture, component responsibilities, data flow diagrams, failure modes, scalability strategy |
| [API Low-Level Design](docs/API-LLD.md) | Module architecture, database schema, Redis data structures, BullMQ queue design, concurrency analysis, fare calculation |
| [WebSocket Gateway HLD](docs/websocket-gateway-hld.md) | System context, design decisions, communication flows, scaling strategy, failure modes |
| [WebSocket Gateway LLD](docs/websocket-gateway-lld.md) | Project structure, module dependencies, auth flow, room management, pub/sub processing, ACK tracking, throttle implementation |

## Key Design Principles

- **Redis-first hot path** — dispatch, location, and matching never touch PostgreSQL
- **Correlation ID everywhere** — end-to-end traceability across API → BullMQ → Redis Pub/Sub → WebSocket → client
- **Dual distributed locks** — prevents double-assignment of rides and drivers
- **Zero global broadcasts** — every WebSocket emit targets a specific room
- **Stateless services** — horizontal scaling by adding instances behind a load balancer
- **Gateway-terminated auth** — JWT validation at NGINX, API trusts injected headers
- **Multi-ride per rider** — riders can have up to 3 concurrent active rides (e.g., booking for family), tracked via Redis SET with automatic cleanup on ride completion/cancellation

## Quick Start

```bash
# Prerequisites: Node.js >= 18, pnpm, Redis, PostgreSQL

# Install dependencies
pnpm install

# Setup database
cd packages/database && pnpm db:push && pnpm db:seed

# Start API server
pnpm --filter api dev

# Start WebSocket gateway
pnpm --filter websocket dev
```

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Node.js >= 18 |
| Framework | NestJS |
| Package Manager | pnpm (workspaces) |
| Build System | Turborepo |
| Database | PostgreSQL + PgBouncer |
| Cache / State | Redis (ZSET, HASH, Pub/Sub, Locks) |
| Queue | BullMQ |
| WebSocket | Socket.IO + Redis Adapter |
| ORM | Drizzle |
| Auth | JWT (gateway-terminated) |
