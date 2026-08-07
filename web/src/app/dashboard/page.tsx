import { Nav } from "@/components/Nav";
import DashboardClient from "./DashboardClient";

export const dynamic = "force-dynamic";

export default function DashboardPage() {
  return (
    <>
      <Nav />
      <main>
        <h1>Dashboard Streamer</h1>
        <p className="sub">Daftarin handle, ambil URL overlay buat OBS, dan tes alert-nya.</p>
        <DashboardClient />
      </main>
    </>
  );
}
