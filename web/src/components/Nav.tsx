import Link from "next/link";

/** Opt-in site chrome. Never rendered by /overlay/[handle] — see RootLayout. */
export function Nav() {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <Link href="/" className="wordmark">
          STREAMO<span>.</span>
        </Link>
        <nav>
          <Link href="/">Streamer</Link>
          <Link href="/dashboard">Dashboard</Link>
        </nav>
      </div>
    </header>
  );
}
