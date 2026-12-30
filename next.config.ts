import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  images: { unoptimized: true },
  // Paquetes de servidor con dependencias nativas u opcionales: se cargan tal cual, sin empaquetar.
  serverExternalPackages: ["pg", "ioredis"],
  turbopack: {
    rules: {
      "*.css": {
        // El loader de Tailwind trata la salida como CSS global. Turbopack enlaza los módulos de forma nativa.
        condition: { not: { path: /\.module\.css$/ } },
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
