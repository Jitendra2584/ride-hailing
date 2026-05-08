export default function Home() {
  return (
    <div className="flex flex-col items-center justify-center gap-8 mt-20">
      <h1 className="text-3xl font-bold">Ride-Hailing Demo</h1>
      <p className="text-gray-400">No auth — pick a role to start</p>
      <div className="flex gap-4">
        <a
          href="/rider"
          className="px-6 py-3 bg-blue-600 hover:bg-blue-500 rounded-lg font-medium"
        >
          🧑 Rider
        </a>
        <a
          href="/driver"
          className="px-6 py-3 bg-green-600 hover:bg-green-500 rounded-lg font-medium"
        >
          🚘 Driver
        </a>
      </div>
    </div>
  );
}
