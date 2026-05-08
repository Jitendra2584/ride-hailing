"use client";

import { useEffect, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";

const API_URL = "/api";
const WS_URL = process.env.NEXT_PUBLIC_WS_URL || "http://localhost:3002";
const MOCK_RIDER_ID = "00000000-0000-4000-a000-000000000001";
const MOCK_REGION = "mumbai-central";

function makeToken() {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = btoa(
    JSON.stringify({
      sub: MOCK_RIDER_ID,
      userId: MOCK_RIDER_ID,
      role: "RIDER",
      region: MOCK_REGION,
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
  const socketRef = useRef<Socket | null>(null);

  const addLog = (event: string, data: any) => {
    setLogs((prev) => [{ time: new Date().toLocaleTimeString(), event, data }, ...prev].slice(0, 50));
  };

  useEffect(() => {
    const socket = io(WS_URL, {
      auth: { token: makeToken() },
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
      const pickup = { lat: 19.076 + Math.random() * 0.05, lng: 72.877 + Math.random() * 0.05 };
      const dropoff = { lat: 19.076 + Math.random() * 0.05, lng: 72.877 + Math.random() * 0.05 };

      const res = await fetch(`${API_URL}/v1/rides`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-User-Id": MOCK_RIDER_ID,
          "X-Correlation-ID": crypto.randomUUID(),
        },
        body: JSON.stringify({
          region: MOCK_REGION,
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
          <p className="text-gray-400 text-sm">ID: {MOCK_RIDER_ID}</p>
        </div>
        <div className="flex items-center gap-3">
          <span className={`w-2 h-2 rounded-full ${connected ? "bg-green-400" : "bg-red-400"}`} />
          <span className="text-sm text-gray-400">{connected ? "WS Connected" : "Disconnected"}</span>
        </div>
      </div>

      <button
        onClick={bookRide}
        disabled={booking}
        className="px-5 py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-lg font-medium"
      >
        {booking ? "Booking..." : "📍 Book a Ride"}
      </button>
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
