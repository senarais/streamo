import type { Metadata } from "next";
import "./globals.css";
import { Providers } from "./providers";

export const metadata: Metadata = {
  title: "Streamo — Donasi streamer di Monad",
  description: "Terima donasi crypto di Monad dengan alert OBS otomatis dan pembaca pesan.",
};

/**
 * Root layout is intentionally chrome-free.
 *
 * /overlay/[handle] renders inside this layout and is composited by OBS on top
 * of the live scene, so anything painted here — a nav bar, a background colour —
 * would show up over the stream. Navigation is opted into per page via <Nav />.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="id">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
