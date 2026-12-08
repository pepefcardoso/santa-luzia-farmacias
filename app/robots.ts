import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/admin",
        "/conta",
        "/checkout",
        "/pagar",
        "/pedido",
        "/acesso",
        "/privacidade/solicitacao",
        "/api",
        "/go/",
        "/busca",
      ],
    },
    sitemap: "https://santaluziafarmacias.com.br/sitemap.xml",
  };
}
