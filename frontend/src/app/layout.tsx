import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { SCRIPT_TEMA } from "@/lib/tema";
import { TemaSincronizar } from "@/components/tema/tema-sincronizar";
import { AvisosProvider } from "@/components/ui/avisos";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-geist-sans",
  display: "swap",
});

export const metadata: Metadata = {
  title: "All2gether — Gestão de Alojamento Local",
  description:
    "SaaS de gestão para Alojamento Local: atribuição automática de tarefas de limpeza.",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "All2gether",
  },
  other: {
    "mobile-web-app-capable": "yes",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#0B5D6B",
  width: "device-width",
  initialScale: 1,
  // Zoom permitido (WCAG 1.4.4). O zoom automático do iOS nos inputs evita-se com text-base.
};

/**
 * RootLayout — estrutura base do App Router (Prompt 121).
 *
 * Versão limpa e funcional, sem Scripts de erro, sem handlers de cache,
 * sem manipulações do Service Worker. Apenas a estrutura obrigatória:
 *   <html lang="pt"> <body> {children} </body> </html>
 *
 * O `suppressHydrationWarning` no <html> é necessário porque o script do tema (lib/tema.ts)
 * injeta a classe `dark` e o color-scheme no <html> antes da hidratação.
 */
export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-PT" suppressHydrationWarning>
      <head>
        {/* Aplica o tema (cookie + sistema) antes de pintar, sem clarão. O CSP já permite scripts inline. */}
        <script dangerouslySetInnerHTML={{ __html: SCRIPT_TEMA }} />
      </head>
      <body className={`${inter.variable} font-sans antialiased`}>
        <TemaSincronizar />
        <AvisosProvider>{children}</AvisosProvider>
      </body>
    </html>
  );
}
