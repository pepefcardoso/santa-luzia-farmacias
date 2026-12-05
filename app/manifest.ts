import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Santa Luzia Farmácias — Painel",
    short_name: "Santa Luzia",
    description: "Painel operacional da equipe Santa Luzia Farmácias",
    start_url: "/admin/pedidos",
    scope: "/admin/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#991b1b",
    lang: "pt-BR",
    icons: [
      {
        src: "/img/favicon.png",
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: "/img/logo.png",
        sizes: "512x512",
        type: "image/png",
      },
    ],
  };
}
