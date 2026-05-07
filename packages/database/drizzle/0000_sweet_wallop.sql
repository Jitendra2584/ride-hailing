CREATE TYPE "public"."driver_status" AS ENUM('ONLINE', 'OFFLINE', 'ON_TRIP');--> statement-breakpoint
CREATE TYPE "public"."payment_method" AS ENUM('ONLINE', 'CASH');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('PENDING', 'COMPLETED', 'FAILED', 'REFUNDED', 'COLLECTED_BY_DRIVER');--> statement-breakpoint
CREATE TYPE "public"."ride_status" AS ENUM('REQUESTED', 'ASSIGNED', 'ACCEPTED', 'STARTED', 'ENDED', 'CANCELLED', 'NO_DRIVER_FOUND');--> statement-breakpoint
CREATE TYPE "public"."trip_status" AS ENUM('STARTED', 'ENDED', 'CANCELLED');--> statement-breakpoint
CREATE TABLE "drivers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "driver_status" DEFAULT 'OFFLINE' NOT NULL,
	"region" text,
	"rating" real DEFAULT 5,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ride_id" uuid NOT NULL,
	"type" "payment_method" NOT NULL,
	"status" "payment_status" DEFAULT 'PENDING' NOT NULL,
	"amount" numeric NOT NULL,
	"idempotency_key" text NOT NULL,
	"psp_reference" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "payments_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "rides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rider_id" uuid NOT NULL,
	"driver_id" uuid,
	"region" text NOT NULL,
	"status" "ride_status" DEFAULT 'REQUESTED' NOT NULL,
	"surge_multiplier" numeric DEFAULT '1.0' NOT NULL,
	"estimated_fare" numeric NOT NULL,
	"pickup_lat" numeric NOT NULL,
	"pickup_lng" numeric NOT NULL,
	"dropoff_lat" numeric NOT NULL,
	"dropoff_lng" numeric NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ride_id" uuid NOT NULL,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"ended_at" timestamp,
	"actual_fare" numeric,
	"distance_km" numeric,
	"status" "trip_status" DEFAULT 'STARTED' NOT NULL,
	CONSTRAINT "trips_ride_id_unique" UNIQUE("ride_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_ride_id_rides_id_fk" FOREIGN KEY ("ride_id") REFERENCES "public"."rides"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rides" ADD CONSTRAINT "rides_rider_id_users_id_fk" FOREIGN KEY ("rider_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rides" ADD CONSTRAINT "rides_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_ride_id_rides_id_fk" FOREIGN KEY ("ride_id") REFERENCES "public"."rides"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_drivers_status" ON "drivers" USING btree ("status");--> statement-breakpoint
CREATE INDEX "idx_payments_status" ON "payments" USING btree ("status");--> statement-breakpoint
CREATE INDEX "idx_payments_idempotency_key" ON "payments" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "idx_rides_region_status" ON "rides" USING btree ("region","status");--> statement-breakpoint
CREATE INDEX "idx_rides_created_at" ON "rides" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idx_rides_rider_id" ON "rides" USING btree ("rider_id");--> statement-breakpoint
CREATE INDEX "idx_rides_driver_id" ON "rides" USING btree ("driver_id");