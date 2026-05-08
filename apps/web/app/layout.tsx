import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Ride Hailing Demo",
  description: "Multi-ride demo frontend",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-gray-950 text-gray-100 min-h-screen">
        <nav className="border-b border-gray-800 px-6 py-3 flex gap-6 items-center">
          <span className="font-bold text-lg">🚗 Ride Demo</span>
          <a href="/" className="hover:text-white text-gray-400">Home</a>
          <a href="/rider" className="hover:text-white text-gray-400">Rider</a>
          <a href="/driver" className="hover:text-white text-gray-400">Driver</a>
        </nav>
        <main className="p-6 max-w-4xl mx-auto">{children}</main>
      </body>
    </html>
  );
}
