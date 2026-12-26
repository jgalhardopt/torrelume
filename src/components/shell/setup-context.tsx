"use client";

/**
 * Which optional parts of Atlas this server has (`atlasSetup()`), for the controls that lead to
 * them: a stranger's install without a Gemini key must not offer a call that can only fail.
 *
 * The server pages that draw the shell pass the booleans down; no address or key leaves the server.
 * Without a provider (a test, a gallery) everything counts as set up.
 */
import { createContext, useContext, type ReactNode } from "react";

import type { AtlasSetup } from "@/lib/atlas/setup";

const AtlasSetupContext = createContext<AtlasSetup>({ chat: true, voice: true });

export function AtlasSetupProvider({
  value,
  children,
}: {
  readonly value: AtlasSetup;
  readonly children: ReactNode;
}) {
  return <AtlasSetupContext value={value}>{children}</AtlasSetupContext>;
}

export const useAtlasSetup = (): AtlasSetup => useContext(AtlasSetupContext);

/** `/atlas` holds the chat and the calls: it leads somewhere as soon as one of them is set up. */
export const hasAtlas = (setup: AtlasSetup): boolean => setup.chat || setup.voice;
