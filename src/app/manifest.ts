import type { MetadataRoute } from "next";

/**
 * Manifiesto de la aplicación web: permite «Añadir a pantalla de inicio» en el móvil y abrir
 * Set2Sweat a pantalla completa, sin la barra del navegador. Next lo sirve en
 * `/manifest.webmanifest` y lo enlaza solo desde el <head>.
 *
 * No hay service worker: instalada, la app sigue necesitando red para cargar. Lo que funciona
 * sin red una vez cargada (sustituciones, borrador, datos) vive en el propio navegador.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Set2Sweat · Volumen semanal y pilares de salud",
    short_name: "Set2Sweat",
    description:
      "Series efectivas por grupo muscular, registro por ejercicio y seis pilares de salud. Funciona sin cuenta, con los datos en tu navegador.",
    lang: "es",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    // Los del tema oscuro, que es el de por defecto: así la pantalla de arranque no parpadea.
    background_color: "#301f41",
    theme_color: "#301f41",
    categories: ["health", "fitness", "sports"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
