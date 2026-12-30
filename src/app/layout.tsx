import { htmlSettings } from "@/i18n/config";
import { tr } from "@/i18n/common";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { ClientErrorListener } from "@/components/shell/ClientErrorListener";
import { DemoBanner } from "@/components/shell/DemoBanner";
import { currentSeeAs } from "@/lib/demo/current-as";
import { UpdatePrompt } from "@/components/shell/UpdatePrompt";
import { DEMO_MODE } from "@/lib/demo/flag";
import { demoMetadata } from "@/lib/demo/metadata";
import { COLOR } from "@/lib/theme/tokens";
import "./globals.css";

// Self-hosted (SIL OFL, licences next to the files): the build needs no network, and no visitor's
// address goes to a font host. Latin subset, variable weight axes.
const spaceGrotesk = localFont({
  src: "./fonts/SpaceGrotesk-latin-var.woff2",
  variable: "--font-space-grotesk",
  weight: "400 600",
  display: "swap",
});

const jetbrainsMono = localFont({
  src: "./fonts/JetBrainsMono-latin-var.woff2",
  variable: "--font-jetbrains-mono",
  weight: "400 500",
  display: "swap",
});

const metadata: Metadata = {
  title: {
    default: tr("{app}"),
    template: tr("%s · {app}"),
  },
  description: tr("Neural task and project manager."),
  applicationName: tr("{app}"),
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
    ],
    shortcut: "/favicon.ico",
    apple: "/apple-touch-icon.png",
  },
  // A private tool: no page of an install belongs in a search engine.
  robots: { index: false, follow: false },
};

export const generateMetadata = (): Metadata =>
  DEMO_MODE ? { ...metadata, ...demoMetadata() } : metadata;

/**
 * The language, time zone and names come from the environment of the running server
 * (`@/i18n/config`), so no page may be prerendered with the build machine's.
 */
export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  // The token, not a hex of its own (`@/lib/theme/tokens`).
  themeColor: COLOR.bg,
  colorScheme: "dark",
  // Phones: lay out at the device width and let the app paint under the notch / home
  // indicator — every fixed surface pads itself back with `env(safe-area-inset-*)`.
  // `maximumScale` is deliberately left alone: pinch-zoom stays available.
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html {...htmlSettings()} className={`${spaceGrotesk.variable} ${jetbrainsMono.variable}`}>
      <body className="bg-bg text-text min-h-dvh overflow-x-hidden antialiased">
        {DEMO_MODE ? <DemoBanner seeAs={await currentSeeAs()} /> : null}
        {children}
        <ClientErrorListener />
        <UpdatePrompt />
      </body>
    </html>
  );
}
