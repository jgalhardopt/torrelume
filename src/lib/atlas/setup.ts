/** What of Atlas is set up on this server (`configured.ts` reads it; the client gets it as a prop). */
export interface AtlasSetup {
  /** The chat: `ATLAS_API_URL` and `ATLAS_API_KEY`. */
  readonly chat: boolean;
  /** Voice calls: `GEMINI_VOICE_API_KEY`. */
  readonly voice: boolean;
}
