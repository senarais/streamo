import type { Metadata } from "next";
import OverlayClient from "./OverlayClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Streamo Overlay",
  // OBS never shows this, but stops a stray share from being indexed.
  robots: { index: false, follow: false },
};

/**
 * OBS Browser Source target: http://localhost:3000/overlay/<handle>
 *
 * `handle` may be a registered handle or a raw 0x address.
 */
export default async function OverlayPage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;

  return (
    <>
      {/*
        OBS composites the page over the scene, so every layer up to <body> has
        to be transparent. Injected here rather than in globals.css so the rest
        of the app keeps its normal background.
      */}
      <style>{`html, body { background: transparent !important; margin: 0; overflow: hidden; }`}</style>
      <OverlayClient handle={handle} />
    </>
  );
}
