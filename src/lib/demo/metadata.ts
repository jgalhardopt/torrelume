/**
 * What the public demo says about itself to search engines and link previews. The front page only: a
 * crawler keeps no cookie, so each page it opens is a new sandbox, and the app's pages ask to be left out.
 */
import type { Metadata } from "next";

import { tr } from "@/i18n/common";
import { appName, locale } from "@/i18n/config";
import { siteUrl } from "@/lib/site-url";

/** Made with the README's pictures (`scripts/screenshots.mjs`). */
const PREVIEW = { url: "/demo/social-preview.png", width: 1280, height: 640 } as const;

/** Read per request: the address and the language belong to the running server. */
export function demoMetadata(): Metadata {
  const title = tr("{app}: every project in sight");
  const description = tr(
    "Try {app} with invented data: a self-hosted canvas for your projects and a control room for your AI agents. Open source, nothing to install.",
  );
  const images = [{ ...PREVIEW, alt: tr("Every project in sight. Agents wait for your signal.") }];
  return {
    metadataBase: new URL(siteUrl()),
    title: { default: title, template: tr("%s · {app}") },
    description,
    robots: { index: true, follow: true },
    openGraph: {
      type: "website",
      url: "/",
      siteName: appName(),
      locale: locale() === "pt" ? "pt_PT" : "en_US",
      title,
      description,
      images,
    },
    twitter: { card: "summary_large_image", title, description, images },
  };
}
