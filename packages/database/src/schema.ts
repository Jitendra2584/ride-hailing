import {
  pgTable,
  uuid,
  text,
  timestamp,
  numeric,
  real,
  index,
  pgEnum,
} from 'drizzle-orm/pg-core';

// Enums
export const rideStatusEnum = pgEnum('ride_status', [
  'REQUESTED',
  'ASSIGNED',
  'ACCEPTED',
  'STARTED',
  'ENDED',
  'CANCELLED',
  'NO_DRIVER_FOUND',
]);

export const driverStatusEnum = pgEnum('driver_status', [
  'ONLINE',
  'OFFLINE',
  'ON_TRIP',
]);

export const paymentMethodEnum = pgEnum('payment_method', ['ONLINE', 'CASH']);

export const paymentStatusEnum = pgEnum('payment_status', [
  'PENDING',
  'COMPLETED',
  'FAILED',
  'REFUNDED',
  'COLLECTED_BY_DRIVER',
]);

export const tripStatusEnum = pgEnum('trip_status', [
  'STARTED',
  'ENDED',
  'CANCELLED',
]);

// Tables
export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  phone: text('phone').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const drivers = pgTable(
  'drivers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').references(() => users.id).notNull(),
    status: driverStatusEnum('status').default('OFFLINE').notNull(),
    region: text('region'),
    rating: real('rating').default(5.0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_drivers_status').on(t.status)]
);

export const rides = pgTable(
  'rides',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    riderId: uuid('rider_id').references(() => users.id).notNull(),
    driverId: uuid('driver_id').references(() => drivers.id),
    region: text('region').notNull(),
    status: rideStatusEnum('status').default('REQUESTED').notNull(),
    surgeMultiplier: numeric('surge_multiplier').default('1.0').notNull(),
    estimatedFare: numeric('estimated_fare').notNull(),
    pickupLat: numeric('pickup_lat').notNull(),
    pickupLng: numeric('pickup_lng').notNull(),
    dropoffLat: numeric('dropoff_lat').notNull(),
    dropoffLng: numeric('dropoff_lng').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_rides_region_status').on(t.region, t.status),
    index('idx_rides_created_at').on(t.createdAt),
    index('idx_rides_rider_id').on(t.riderId),
    index('idx_rides_driver_id').on(t.driverId),
  ]
);

export const trips = pgTable('trips', {
  id: uuid('id').defaultRandom().primaryKey(),
  rideId: uuid('ride_id').references(() => rides.id).notNull().unique(),
  startedAt: timestamp('started_at').defaultNow().notNull(),
  endedAt: timestamp('ended_at'),
  actualFare: numeric('actual_fare'),
  distanceKm: numeric('distance_km'),
  status: tripStatusEnum('status').default('STARTED').notNull(),
});

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    rideId: uuid('ride_id').references(() => rides.id).notNull(),
    type: paymentMethodEnum('type').notNull(),
    status: paymentStatusEnum('status').default('PENDING').notNull(),
    amount: numeric('amount').notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    pspReference: text('psp_reference'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_payments_status').on(t.status),
    index('idx_payments_idempotency_key').on(t.idempotencyKey),
  ]
);
