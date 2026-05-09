"use client";

import { useEffect, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";

const API_URL = "/api";
const WS_URL = process.env.NEXT_PUBLIC_WS_URL || "http://localhost:3002";
const MOCK_RIDER_ID = "00000000-0000-4000-a000-000000000001";

const REGIONS = [
  { id: "mumbai-central", label: "Mumbai Central", lat: 18.9712, lng: 72.8194 },
  { id: "mumbai-western", label: "Mumbai Western", lat: 19.0596, lng: 72.8295 },
  { id: "delhi-central", label: "Delhi Central", lat: 28.6139, lng: 77.209 },
  { id: "bangalore-central", label: "Bangalore Central", lat: 12.9716, lng: 77.5946 },
];

function makeToken(regionId: string) {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = btoa(
    JSON.stringify({
      sub: MOCK_RIDER_ID,
      userId: MOCK_RIDER_ID,
      role: "RIDER",
      region: regionId,
      exp: Math.floor(Date.now() / 1000) + 86400,
    })
  );
  return `${header}.${body}.${btoa("demo")}`;
}

interface Ride {
  id: string;
  status: string;
  estimatedFare: string;
  otp: number | null;
  paid?: boolean;
  paymentPending?: boolean;
}

interface LogEntry {
  time: string;
  event: string;
  data: any;
}

export default function RiderPage() {
  const [rides, setRides] = useState<Ride[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [connected, setConnected] = useState(false);
  const [booking, setBooking] = useState(false);
  const [region, setRegion] = useState(REGIONS[0]!);
  const socketRef = useRef<Socket | null>(null);

  const addLog = (event: string, data: any) => {
    setLogs((prev) => [{ time: new Date().toLocaleTimeString(), event, data }, ...prev].slice(0, 50));
  };

  useEffect(() => {
    const socket = io(WS_URL, {
      auth: { token: makeToken(region.id) },
      transports: ["websocket"],
    });

    socket.on("connect", () => {
      setConnected(true);
      addLog("CONNECTED", { socketId: socket.id });
    });

    socket.on("disconnect", () => {
      setConnected(false);
      addLog("DISCONNECTED", {});
    });

    socket.on("RIDE_ACCEPTED", (data) => {
      addLog("RIDE_ACCEPTED", data);
      setRides((prev) => prev.map((r) => (r.id === data.rideId ? { ...r, status: "ACCEPTED" } : r)));
    });

    socket.on("RIDE_ENDED", (data) => {
      addLog("RIDE_ENDED", data);
      setRides((prev) => prev.map((r) => (r.id === data.rideId ? { ...r, status: "ENDED" } : r)));
    });

    socket.on("RIDE_CANCELLED", (data) => {
      addLog("RIDE_CANCELLED", data);
      setRides((prev) => prev.map((r) => (r.id === data.rideId ? { ...r, status: "CANCELLED" } : r)));
    });

    socket.on("NO_DRIVER_FOUND", (data) => {
      addLog("NO_DRIVER_FOUND", data);
      setRides((prev) => prev.map((r) => (r.id === data.rideId ? { ...r, status: "NO_DRIVER_FOUND" } : r)));
    });

    socketRef.current = socket;
    return () => { socket.disconnect(); };
  }, []);

  const bookRide = async () => {
    setBooking(true);
    try {
      const pickup = { lat: region.lat + Math.random() * 0.05, lng: region.lng + Math.random() * 0.05 };
      const dropoff = { lat: region.lat + Math.random() * 0.05, lng: region.lng + Math.random() * 0.05 };

      const res = await fetch(`${API_URL}/v1/rides`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-User-Id": MOCK_RIDER_ID,
          "X-Correlation-ID": crypto.randomUUID(),
        },
        body: JSON.stringify({
          region: region.id,
          pickupLat: pickup.lat,
          pickupLng: pickup.lng,
          dropoffLat: dropoff.lat,
          dropoffLng: dropoff.lng,
          paymentMethod: "ONLINE",
        }),
      });

      const ride = await res.json();
      if (res.ok) {
        setRides((prev) => [{ id: ride.id, status: ride.status, estimatedFare: ride.estimatedFare, otp: ride.otp }, ...prev]);
        addLog("RIDE_CREATED", ride);
      } else {
        addLog("BOOKING_ERROR", ride);
      }
    } catch (err: any) {
      addLog("NETWORK_ERROR", { message: err.message });
    } finally {
      setBooking(false);
    }
  };

  const endRide = async (rideId: string) => {
    try {
      const res = await fetch(`${API_URL}/v1/rides/${rideId}/end`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-User-Id": MOCK_RIDER_ID,
          "X-Correlation-ID": crypto.randomUUID(),
        },
      });
      const result = await res.json();
      if (!res.ok) addLog("END_RIDE_ERROR", result);
    } catch (err: any) {
      addLog("NETWORK_ERROR", { message: err.message });
    }
  };

  const payRide = async (rideId: string, amount: string, type: "ONLINE" | "CASH") => {
    try {
      const res = await fetch(`${API_URL}/v1/payments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-User-Id": MOCK_RIDER_ID,
          "X-Correlation-ID": crypto.randomUUID(),
        },
        body: JSON.stringify({
          rideId,
          amount,
          type,
          idempotencyKey: `${rideId}-${MOCK_RIDER_ID}`,
        }),
      });
      const result = await res.json();
      if (res.ok) {
        addLog("PAYMENT_SUCCESS", { ...result, type });
        setRides((prev) => prev.map((r) => (r.id === rideId ? { ...r, paid: true, paymentPending: false } : r)));
      } else {
        addLog("PAYMENT_ERROR", result);
      }
    } catch (err: any) {
      addLog("NETWORK_ERROR", { message: err.message });
    }
  };

  const statusColor = (status: string) => {
    const colors: Record<string, string> = {
      REQUESTED: "bg-yellow-600",
      ACCEPTED: "bg-green-600",
      STARTED: "bg-purple-600",
      ENDED: "bg-gray-600",
      CANCELLED: "bg-red-600",
      NO_DRIVER_FOUND: "bg-red-800",
    };
    return colors[status] || "bg-gray-700";
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">🧑 Rider View</h1>
          <p className="text-gray-400 text-sm">ID: {MOCK_RIDER_ID} • Region: {region.label}</p>
        </div>
        <div className="flex items-center gap-3">
          <span className={`w-2 h-2 rounded-full ${connected ? "bg-green-400" : "bg-red-400"}`} />
          <span className="text-sm text-gray-400">{connected ? "WS Connected" : "Disconnected"}</span>
        </div>
      </div>

      <div className="flex items-center gap-4 flex-wrap">
        <select
          value={region.id}
          onChange={(e) => setRegion(REGIONS.find((r) => r.id === e.target.value)!)}
          className="px-3 py-2.5 rounded-lg bg-gray-800 border border-gray-700 text-sm"
        >
          {REGIONS.map((r) => (
            <option key={r.id} value={r.id}>{r.label}</option>
          ))}
        </select>
        <button
          onClick={bookRide}
          disabled={booking}
          className="px-5 py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg font-medium"
        >
          {booking ? "Booking..." : "📍 Book a Ride"}
        </button>
      </div>
      <p className="text-xs text-gray-500">You can book up to 3 concurrent rides</p>

      <section>
        <h2 className="text-lg font-semibold mb-3">Rides ({rides.filter((r) => !["ENDED", "CANCELLED", "NO_DRIVER_FOUND"].includes(r.status)).length}/3 active)</h2>
        {rides.length === 0 && <p className="text-gray-500">No rides yet. Book one!</p>}
        <div className="grid gap-3">
          {rides.map((ride) => (
            <div key={ride.id} className="border border-gray-800 rounded-lg p-4">
              <div className="flex justify-between items-center">
                <div>
                  <p className="font-mono text-sm text-gray-300">{ride.id.slice(0, 8)}...</p>
                  <p className="text-sm text-gray-400">₹{ride.estimatedFare}</p>
                  {ride.otp && <p className="text-lg font-bold text-yellow-400 mt-1">OTP: {ride.otp}</p>}
                </div>
                <div className="flex items-center gap-3">
                  <span className={`px-3 py-1 rounded text-xs font-medium ${statusColor(ride.status)}`}>
                    {ride.status}
                  </span>
                  {(ride.status === "ACCEPTED" || ride.status === "STARTED") && (
                    <button
                      onClick={() => endRide(ride.id)}
                      className="px-3 py-1.5 bg-red-600 hover:bg-red-500 rounded text-xs font-medium"
                    >
                      End Trip
                    </button>
                  )}
                  {ride.status === "ENDED" && !ride.paid && !ride.paymentPending && (
                    <button
                      onClick={() => setRides((prev) => prev.map((r) => (r.id === ride.id ? { ...r, paymentPending: true } : r)))}
                      className="px-3 py-1.5 bg-purple-600 hover:bg-purple-500 rounded text-xs font-medium"
                    >
                      Pay ₹{ride.estimatedFare}
                    </button>
                  )}
                  {ride.status === "ENDED" && !ride.paid && ride.paymentPending && (
                    <div className="flex gap-2">
                      <button
                        onClick={() => payRide(ride.id, ride.estimatedFare, "ONLINE")}
                        className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 rounded text-xs font-medium"
                      >
                        Online
                      </button>
                      <button
                        onClick={() => payRide(ride.id, ride.estimatedFare, "CASH")}
                        className="px-3 py-1.5 bg-yellow-600 hover:bg-yellow-500 rounded text-xs font-medium"
                      >
                        Cash
                      </button>
                    </div>
                  )}
                  {ride.paid && (
                    <span className="text-xs text-green-400">✓ Paid</span>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold mb-3">Event Log</h2>
        <div className="bg-gray-900 rounded-lg p-4 max-h-64 overflow-y-auto font-mono text-xs space-y-1">
          {logs.length === 0 && <p className="text-gray-600">Waiting for events...</p>}
          {logs.map((log, i) => (
            <div key={i} className="flex gap-2">
              <span className="text-gray-600">{log.time}</span>
              <span className="text-green-400">{log.event}</span>
              <span className="text-gray-400 truncate">{JSON.stringify(log.data)}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
