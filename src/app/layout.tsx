import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans, Space_Grotesk } from "next/font/google";
import "./globals.css";
import "./brand.css";
import "./workout.css";

const display = Space_Grotesk({
  variable: "--font-display-src",
  subsets: ["latin"],
  weight: ["500", "600", "700"],
});

const sans = Plus_Jakarta_Sans({
  variable: "--font-sans-src",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const mono = JetBrains_Mono({
  variable: "--font-mono-src",
  subsets: ["latin"],
  weight: ["400", "500"],
});

export const metadata: Metadata = {
  title: "Set2Sweat · Volumen semanal y pilares de salud",
  description:
    "Registra las series efectivas de 15 grupos musculares sobre un mapa corporal interactivo y compara tu semana con seis pilares de salud y recuperación. Funciona sin cuenta, con los datos en tu navegador.",
  applicationName: "Set2Sweat",
  // iOS: nombre bajo el icono al añadirla a la pantalla de inicio y apertura sin barra de Safari.
  appleWebApp: { capable: true, title: "Set2Sweat" },
  openGraph: {
    title: "Set2Sweat · Volumen semanal y pilares de salud",
    description:
      "Mapa corporal SVG interactivo, sesiones rápidas y seis pilares de salud. Funciona sin cuenta, con los datos en tu navegador.",
    type: "website",
    locale: "es_ES",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#301f41",
};

/**
 * Tema sin parpadeo ni error de hidratación: el servidor siempre emite `data-theme="dark"`
 * y este script síncrono, que el navegador ejecuta al analizar <head> (antes del primer
 * pintado y antes de que React hidrate), lo cambia si la visita guardó otra preferencia.
 * `suppressHydrationWarning` en <html> le dice a React que respete ese atributo.
 * La clave y los valores deben coincidir con los de `ThemeToggle.tsx`.
 */
const THEME_SCRIPT = `(function(){try{
  var t=localStorage.getItem("openrep.theme"),d=document.documentElement.dataset;
  if(t==="system"||t==="light"||t==="dark"){
    d.themeChoice=t;
    d.theme=t==="system"?(matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"):t;
  }
}catch(e){}})()`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="es"
      data-theme="dark"
      suppressHydrationWarning
      className={`${display.variable} ${sans.variable} ${mono.variable} antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
