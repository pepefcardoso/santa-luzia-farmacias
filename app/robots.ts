import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/admin", "/conta", "/checkout", "/pagar", "/api", "/go/"],
    },
    sitemap: "https://santaluziafarmacias.com.br/sitemap.xml",
  };
}
