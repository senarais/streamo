import Link from "next/link";

/** Opt-in site chrome. Never rendered by /overlay/[handle] — see RootLayout. */
export function Nav() {
  return (
    <nav>
      <Link href="/">Streamo</Link>
      <Link href="/dashboard">Dashboard Streamer</Link>
    </nav>
  );
}
