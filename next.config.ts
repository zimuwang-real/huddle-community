import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // postgres uses Node APIs; keep it out of the bundler.
  serverExternalPackages: ["postgres"],
  // Course documents are uploaded through a page action (1 MB by default).
  // Vercel refuses request bodies over 4.5 MB; src/lib/extract.ts allows 4 MB files.
  experimental: { serverActions: { bodySizeLimit: "4.5mb" } },
};

export default nextConfig;
