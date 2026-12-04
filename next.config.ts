import type { NextConfig } from "next";
import {
  BASE_SECURITY_HEADERS,
  buildStaticCsp,
  getCspHeaderName,
  type CspMode,
} from "./lib/security-headers";

const cspMode: CspMode =
  process.env.CSP_MODE === "report-only" ? "report-only" : "enforce";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["sharp"],
  experimental: {
    serverActions: {
      // F2-03: 1 file <= 5 MB per request + multipart overhead; applies to all Server Actions
      bodySizeLimit: "6mb",
    },
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "api.qrserver.com",
      },
    ],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          ...BASE_SECURITY_HEADERS,
          {
            key: getCspHeaderName(cspMode),
            value: buildStaticCsp(),
          },
        ],
      },
      {
        source: "/api/auth/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "no-store",
          },
        ],
      },
      {
        source: "/admin/pedidos/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "no-store",
          },
        ],
      },
    ];
  },
  async redirects() {
    return [
      {
        source: "/go/google.html",
        destination: "/go/km60",
        permanent: true,
      },
      {
        source: "/go/google-unidade-2.html",
        destination: "/go/morrotes",
        permanent: true,
      },
      {
        source: "/go/instagram.html",
        destination: "/go/instagram",
        permanent: true,
      },
      {
        source: "/go/facebook.html",
        destination: "/go/facebook",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
