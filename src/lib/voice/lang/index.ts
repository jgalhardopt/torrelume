import { locale, type Locale } from "@/i18n/config";

import { en } from "./en";
import { pt } from "./pt";
import type { CallLanguage } from "./types";

export type { CallLanguage, NumberOptions, SpokenDate } from "./types";

const LANGUAGES: Readonly<Record<Locale, CallLanguage>> = { en, pt };

/** The call's language: the instance's. Read at call time, never frozen at import. */
export const callLanguage = (): CallLanguage => LANGUAGES[locale()];
