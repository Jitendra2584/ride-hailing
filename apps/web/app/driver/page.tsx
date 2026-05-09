"use client";

import { useEffect, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";

const API_URL = "/api";
const WS_URL = process.env.NEXT_PUBLIC_WS_URL || "http://localhost:3002";
const MOCK_DRIVER_ID = "00000000-0000-4000-a000-000000000003";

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
      sub: MOCK_DRIVER_ID,
      userId: MOCK_DRIVER_ID,
      role: "DRIVER",
      region: regionId,
      exp: Math.floor(Date.now() / 1000) + 86400,
    })
  );
  return `${header}.${body}.${btoa("demo")}`;
}

interface RideRequest {
  rideId: string;
  region: string;
  estimatedFare?: string;
  correlationId: string;
  timestamp: number;
}

interface LogEntry {
  time: string;
  event: string;
  data: any;
}

export default function DriverPage() {
  const [online, setOnline] = useState(false);
  const [connected, setConnected] = useState(false);
  const [region, setRegion] = useState(REGIONS[0]!);
  const [requests, setRequests] = useState<RideRequest[]>([]);
  const [currentRide, setCurrentRide] = useState<{ rideId: string; otp: number | null } | null>(null);
  const [completedRide, setCompletedRide] = useState<{ rideId: string; paid: boolean } | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const socketRef = useRef<Socket | null>(null);

  const addLog = (event: string, data: any) => {
    setLogs((prev) => [{ time: new Date().toLocaleTimeString(), event, data }, ...prev].slice(0, 50));
  };

  const updateRegionOnServer = async (r: typeof REGIONS[number]) => {
    try {
      await fetch(`${API_URL}/v1/drivers/${MOCK_DRIVER_ID}/location`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-User-Id": MOCK_DRIVER_ID,
          "X-Correlation-ID": crypto.randomUUID(),
        },
        body: JSON.stringify({ lat: r.lat, lng: r.lng, region: r.id }),
      });
      addLog("REGION_UPDATED", { region: r.id });
    } catch (err: any) {
      addLog("REGION_UPDATE_ERROR", { message: err.message });
    }
  };

  const handleRegionChange = (regionId: string) => {
    const r = REGIONS.find((x) => x.id === regionId);
    if (!r) return;
    setRegion(r);
    if (online) updateRegionOnServer(r);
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
      setOnline(false);
      addLog("DISCONNECTED", {});
    });

    socket.on("NEW_RIDE_REQUEST", (data, ack) => {
      addLog("NEW_RIDE_REQUEST", data);
      setRequests((prev) => [{ ...data, timestamp: Date.now() }, ...prev]);
      if (ack) ack("received");
    });

    socket.on("RIDE_ACCEPTED", (data) => {
      addLog("RIDE_ACCEPTED", data);
      setCurrentRide((prev) => prev ? { ...prev, otp: data.otp ?? prev.otp } : { rideId: data.rideId, otp: data.otp });
    });

    socket.on("RIDE_ENDED", (data) => {
      addLog("RIDE_ENDED", data);
      setCompletedRide({ rideId: data.rideId, paid: false });
      setCurrentRide(null);
    });

    socket.on("RIDE_CANCELLED", (data) => {
      addLog("RIDE_CANCELLED", data);
      setCurrentRide(null);
    });

    socket.on("PAYMENT_SUCCESS", (data) => {
      addLog("PAYMENT_SUCCESS", data);
      setCompletedRide((prev) => prev?.rideId === data.rideId ? { ...prev, paid: true } : prev);
    });

    socketRef.current = socket;
    return () => { socket.disconnect(); };
  }, []);

  const goOnline = () => {
    socketRef.current?.emit("DRIVER_ONLINE");
    setOnline(true);
    updateRegionOnServer(region);
    addLog("DRIVER_ONLINE", { region: region.id });
  };

  const goOffline = () => {
    socketRef.current?.emit("DRIVER_OFFLINE");
    setOnline(false);
    fetch(`${API_URL}/v1/drivers/${MOCK_DRIVER_ID}/status`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-User-Id": MOCK_DRIVER_ID,
        "X-Correlation-ID": crypto.randomUUID(),
      },
      body: JSON.stringify({ status: "OFFLINE", region: region.id }),
    }).catch(() => {});
    addLog("DRIVER_OFFLINE", {});
  };

  const acceptRide = async (rideId: string) => {
    try {
      socketRef.current?.emit("DRIVER_ACK_RIDE", { rideId, correlationId: crypto.randomUUID() });

      const res = await fetch(`${API_URL}/v1/drivers/${MOCK_DRIVER_ID}/accept`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-User-Id": MOCK_DRIVER_ID,
          "X-Correlation-ID": crypto.randomUUID(),
        },
        body: JSON.stringify({ rideId }),
      });

      const result = await res.json();
      if (res.ok) {
        addLog("ACCEPT_SUCCESS", result);
        setRequests((prev) => prev.filter((r) => r.rideId !== rideId));
        setCurrentRide({ rideId, otp: result.otp });
      } else {
        addLog("ACCEPT_ERROR", result);
      }
    } catch (err: any) {
      addLog("NETWORK_ERROR", { message: err.message });
    }
  };

  const rejectRide = (rideId: string) => {
    fetch(`${API_URL}/v1/drivers/${MOCK_DRIVER_ID}/reject`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-User-Id": MOCK_DRIVER_ID,
        "X-Correlation-ID": crypto.randomUUID(),
      },
      body: JSON.stringify({ rideId }),
    }).catch(() => {});
    setRequests((prev) => prev.filter((r) => r.rideId !== rideId));
    addLog("RIDE_REJECTED", { rideId });
  };

  const endRide = async () => {
    if (!currentRide) return;
    try {
      const res = await fetch(`${API_URL}/v1/rides/${currentRide.rideId}/end`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-User-Id": MOCK_DRIVER_ID,
          "X-Correlation-ID": crypto.randomUUID(),
        },
      });
      const result = await res.json();
      if (!res.ok) addLog("END_RIDE_ERROR", result);
    } catch (err: any) {
      addLog("NETWORK_ERROR", { message: err.message });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">🚘 Driver View</h1>
          <p className="text-gray-400 text-sm">ID: {MOCK_DRIVER_ID}</p>
        </div>
        <div className="flex items-center gap-3">
          <span className={`w-2 h-2 rounded-full ${connected ? "bg-green-400" : "bg-red-400"}`} />
          <span className="text-sm text-gray-400">{connected ? "WS Connected" : "Disconnected"}</span>
        </div>
      </div>

      <div className="flex items-center gap-4 flex-wrap">
        <select
          value={region.id}
          onChange={(e) => handleRegionChange(e.target.value)}
          className="px-3 py-2.5 rounded-lg bg-gray-800 border border-gray-700 text-sm"
        >
          {REGIONS.map((r) => (
            <option key={r.id} value={r.id}>{r.label}</option>
          ))}
        </select>
        <button
          onClick={online ? goOffline : goOnline}
          className={`px-5 py-2.5 rounded-lg font-medium ${
            online ? "bg-red-600 hover:bg-red-500" : "bg-green-600 hover:bg-green-500"
          }`}
        >
          {online ? "Go Offline" : "Go Online"}
        </button>
        <span className={`text-sm ${online ? "text-green-400" : "text-gray-500"}`}>
          {online ? `● Accepting rides in ${region.label}` : "○ Offline"}
        </span>
      </div>

      {completedRide && (
        <div className={`border rounded-lg p-4 ${completedRide.paid ? "border-green-800 bg-green-950" : "border-yellow-800 bg-yellow-950"}`}>
          <div className="flex justify-between items-center">
            <div>
              <p className="font-medium">{completedRide.paid ? "✓ Payment Received" : "⏳ Awaiting Payment"}</p>
              <p className="font-mono text-sm text-gray-400">{completedRide.rideId.slice(0, 8)}...</p>
            </div>
            {completedRide.paid && (
              <button
                onClick={() => setCompletedRide(null)}
                className="px-3 py-1.5 bg-gray-700 hover:bg-gray-600 rounded text-xs font-medium"
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      {currentRide && (
        <div className="border border-green-800 bg-green-950 rounded-lg p-4">
          <div className="flex justify-between items-center">
            <div>
              <p className="text-green-400 font-medium">Active Ride</p>
              <p className="font-mono text-sm">{currentRide.rideId}</p>
              {currentRide.otp && <p className="text-lg font-bold text-yellow-400 mt-1">OTP: {currentRide.otp}</p>}
            </div>
            <button
              onClick={endRide}
              className="px-4 py-2 bg-red-600 hover:bg-red-500 rounded-lg text-sm font-medium"
            >
              End Trip
            </button>
          </div>
        </div>
      )}

      <section>
        <h2 className="text-lg font-semibold mb-3">Incoming Ride Requests ({requests.length})</h2>
        {requests.length === 0 && (
          <p className="text-gray-500">{online ? "Waiting for ride requests..." : "Go online to receive requests"}</p>
        )}
        <div className="grid gap-3">
          {requests.map((req) => (
            <div key={req.rideId + req.timestamp} className="border border-gray-800 rounded-lg p-4 flex justify-between items-center">
              <div>
                <p className="font-mono text-sm text-gray-300">{req.rideId.slice(0, 8)}...</p>
                <p className="text-xs text-gray-500">Region: {req.region}</p>
                {req.estimatedFare && <p className="text-sm font-semibold text-yellow-400">₹{req.estimatedFare}</p>}
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => rejectRide(req.rideId)}
                  className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-sm font-medium"
                >
                  Reject
                </button>
                <button
                  onClick={() => acceptRide(req.rideId)}
                  disabled={!!currentRide}
                  className="px-4 py-2 bg-green-600 hover:bg-green-500 disabled:opacity-50 rounded-lg text-sm font-medium"
                >
                  Accept
                </button>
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
