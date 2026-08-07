import { Nav } from "@/components/Nav";
import DashboardClient from "./DashboardClient";

export const dynamic = "force-dynamic";

export default function DashboardPage() {
  return (
    <>
      <Nav />
      <main className="shell">
        <p className="eyebrow">Panel streamer</p>
        <h1>Dashboard</h1>
        <p className="lede">
          Daftarkan handle, pasang overlay di OBS, dan pantau donasi yang masuk.
        </p>
        <DashboardClient />
      </main>
    </>
  );
}
