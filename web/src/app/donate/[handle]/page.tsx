import { Nav } from "@/components/Nav";
import DonateClient from "./DonateClient";

export const dynamic = "force-dynamic";

export default async function DonatePage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  const normalized = handle.toLowerCase();

  return (
    <>
      <Nav />
      <main className="shell">
        <p className="eyebrow">Donasi</p>
        <h1>@{normalized}</h1>
        <p className="lede">
          Pesan kamu dibacakan otomatis di stream, dan donasinya langsung masuk ke wallet streamer.
        </p>
        <DonateClient handle={normalized} />
      </main>
    </>
  );
}
