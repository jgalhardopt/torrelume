import type { MetadataRoute } from "next";
import { appName, langTag } from "@/i18n/config";
import { COLOR } from "@/lib/theme/tokens";

/** Read per request, so the installed app carries this instance's name (`APP_NAME`). */
export const dynamic = "force-dynamic";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: appName(),
    short_name: appName(),
    lang: langTag(),
    display: "standalone",
    background_color: COLOR.bg,
    theme_color: COLOR.bg,
    start_url: "/sala",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
