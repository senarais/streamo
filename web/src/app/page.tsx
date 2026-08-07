import Link from "next/link";
import { Nav } from "@/components/Nav";
import { TallyStrip } from "@/components/TallyStrip";
import { StreamerDirectory } from "@/components/StreamerDirectory";
import { activeChain, donationsAddress, explorerUrl, tokens } from "@/lib/config";

export const dynamic = "force-dynamic";

export default function Home() {
  return (
    <>
      <Nav />
      <main className="shell">
        <p className="eyebrow">Donasi streamer · {activeChain.name}</p>
        <h1>Penonton kirim donasi, OBS langsung bunyi.</h1>
        <p className="lede">
          Donasi masuk ke wallet streamer di transaksi yang sama — Streamo tidak pernah menahan
          dana. Alert, chime, dan pembaca pesan otomatis muncul di stream dalam hitungan detik.
        </p>

        <TallyStrip />

        <div className="panel">
          <h2>Streamer terdaftar</h2>
          <StreamerDirectory />
        </div>

        <div className="panel">
          <h2>Mulai terima donasi</h2>
          <ol className="steps">
            <li>
              Buka <Link href="/dashboard">Dashboard</Link>, hubungkan wallet, daftarkan handle.
            </li>
            <li>
              Salin URL overlay, pasang di OBS sebagai <strong>Browser Source</strong>.
            </li>
            <li>Kirim test alert untuk menyetel posisi dan volume.</li>
            <li>
              Bagikan link <code>/donate/handle-kamu</code> ke penonton.
            </li>
          </ol>
        </div>

        <div className="panel panel-tight">
          <h2>Konfigurasi</h2>
          <div className="scroll-x">
            <table>
              <tbody>
                <tr>
                  <th>Chain</th>
                  <td className="mono">
                    {activeChain.name} · id {activeChain.id}
                  </td>
                </tr>
                <tr>
                  <th>Kontrak</th>
                  <td>
                    {donationsAddress ? (
                      <a
                        className="mono"
                        href={`${explorerUrl}/address/${donationsAddress}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {donationsAddress} ↗
                      </a>
                    ) : (
                      <span className="note">belum diset</span>
                    )}
                  </td>
                </tr>
                <tr>
                  <th>Token</th>
                  <td className="mono">{tokens.map((t) => t.symbol).join(" · ")}</td>
                </tr>
                <tr>
                  <th>Diagnostik</th>
                  <td>
                    <a href="/api/status" target="_blank" rel="noreferrer">
                      /api/status ↗
                    </a>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </main>
    </>
  );
}
