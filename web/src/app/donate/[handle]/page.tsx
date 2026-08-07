import { Nav } from "@/components/Nav";
import DonateClient from "./DonateClient";

export const dynamic = "force-dynamic";

export default async function DonatePage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  const normalized = handle.toLowerCase();

  return (
    <>
      <Nav />
      <main>
        <h1>Donasi ke @{normalized}</h1>
        <p className="sub">
          Donasi kamu langsung masuk ke wallet streamer, dan pesannya dibacain otomatis di stream.
        </p>
        <DonateClient handle={normalized} />
      </main>
    </>
  );
}
