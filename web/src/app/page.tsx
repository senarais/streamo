import Link from "next/link";
import { Nav } from "@/components/Nav";
import { activeChain, donationsAddress, explorerUrl, tokens } from "@/lib/config";

export const dynamic = "force-dynamic";

export default function Home() {
  return (
    <>
      <Nav />
      <main>
        <h1>Streamo</h1>
        <p className="sub">
          Donasi crypto buat streamer di {activeChain.name}, langsung nyambung ke OBS — alert,
          suara, dan pembaca pesan otomatis.
        </p>

        {!donationsAddress && (
          <div className="banner">
            Kontrak belum di-deploy. Jalanin deploy dulu, lalu isi{" "}
            <code>NEXT_PUBLIC_DONATIONS_ADDRESS</code> di <code>web/.env.local</code>. Lihat
            README di root project.
          </div>
        )}

        <div className="panel">
          <h2>Buat streamer</h2>
          <ol style={{ margin: 0, paddingLeft: 20 }}>
            <li>
              Buka <Link href="/dashboard">Dashboard</Link>, connect wallet, daftarin handle.
            </li>
            <li>Salin URL overlay, masukin ke OBS sebagai Browser Source.</li>
            <li>Klik &ldquo;Kirim test alert&rdquo; buat nyetel posisi dan volume.</li>
            <li>
              Bagiin link <code>/donate/handle-kamu</code> ke penonton.
            </li>
          </ol>
        </div>

        <div className="panel">
          <h2>Buat penonton</h2>
          <p className="note" style={{ marginTop: 0 }}>
            Buka <code>/donate/&lt;handle&gt;</code>, connect wallet, pilih token, tulis pesan.
            Dana langsung masuk ke wallet streamer — kontraknya nggak pernah nahan dana kamu.
          </p>
        </div>

        <div className="panel">
          <h2>Konfigurasi aktif</h2>
          <table>
            <tbody>
              <tr>
                <th>Chain</th>
                <td>
                  {activeChain.name} (id {activeChain.id})
                </td>
              </tr>
              <tr>
                <th>Kontrak</th>
                <td>
                  {donationsAddress ? (
                    <a
                      href={`${explorerUrl}/address/${donationsAddress}`}
                      target="_blank"
                      rel="noreferrer"
                      className="mono"
                    >
                      {donationsAddress} ↗
                    </a>
                  ) : (
                    <span className="note">belum di-set</span>
                  )}
                </td>
              </tr>
              <tr>
                <th>Token</th>
                <td>{tokens.map((t) => t.symbol).join(", ")}</td>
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
      </main>
    </>
  );
}
