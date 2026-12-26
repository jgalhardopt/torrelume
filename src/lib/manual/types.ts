/**
 * The manual as data: the shapes both languages fill in (`content.en.ts`, `content.pt.ts`).
 *
 * This file holds types only, so client components may import it. The text itself is server-only:
 * `index.ts` loads the instance's language and hands it over as props or as the answer of the
 * help action.
 *
 * Text conventions, understood by `components/manual/inline.tsx`:
 *   `Save`              a control, written exactly as on the screen, or a piece of code
 *   **bold**
 *   [text](#section)    another section of the manual
 *   [text](/settings)   a page of the app
 *   {app} {owner} {site}  filled in by the loader (`{site}` is NEXT_PUBLIC_SITE_URL)
 */
export type ManualTone = "teal" | "terracotta" | "orange" | "muted";

export type ManualBlock =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "bullets"; readonly items: readonly string[] }
  | {
      readonly kind: "steps";
      readonly items: readonly { readonly title: string; readonly text: string }[];
    }
  | {
      readonly kind: "cards";
      readonly items: readonly {
        readonly title: string;
        readonly text: string;
        readonly badge?: string;
      }[];
    }
  | {
      readonly kind: "callout";
      readonly tone: ManualTone;
      readonly title: string;
      readonly text: string;
    }
  | {
      readonly kind: "flow";
      readonly title: string;
      readonly steps: readonly { readonly label: string; readonly text: string }[];
      readonly note?: string;
    }
  | {
      readonly kind: "legend";
      readonly items: readonly {
        readonly tone: ManualTone;
        readonly name: string;
        readonly text: string;
      }[];
    }
  | {
      readonly kind: "lifecycle";
      readonly title: string;
      readonly states: readonly {
        readonly name: string;
        readonly tone: ManualTone;
        readonly text: string;
      }[];
    }
  | {
      readonly kind: "table";
      readonly head: readonly string[];
      readonly rows: readonly (readonly string[])[];
    }
  | {
      readonly kind: "keys";
      readonly rows: readonly { readonly keys: readonly string[]; readonly does: string }[];
    }
  | { readonly kind: "code"; readonly label: string; readonly text: string }
  | ManualMap;

/**
 * A map with boxes and numbered arrows. Coordinates live in the SVG's `width` × `height` space;
 * arrows leave and reach the boxes at their edges (`map-geometry.ts`) and pass through the `via`
 * points, if any. Each arrow has a number in the drawing and its full sentence in the list below,
 * which is also the text version for screen readers and the phone.
 */
export type ManualMap = {
  readonly kind: "map";
  readonly title: string;
  readonly width: number;
  readonly height: number;
  readonly zones: readonly {
    readonly label: string;
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly tone: ManualTone;
  }[];
  readonly nodes: readonly {
    readonly id: string;
    readonly label: string;
    readonly sub?: readonly string[];
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly tone: ManualTone;
  }[];
  readonly edges: readonly {
    readonly from: string;
    readonly to: string;
    readonly text: string;
    readonly tone: ManualTone;
    /** An arrow head at both ends: the conversation goes both ways. */
    readonly both?: boolean;
    /** Dashed: only there when an optional integration is on. */
    readonly optional?: boolean;
    readonly via?: readonly (readonly [number, number])[];
    /** Where the number sits along the arrow (0–1, half way by default), to clear a crossing. */
    readonly labelAt?: number;
  }[];
  readonly note?: string;
};

export type ManualSection = {
  /** Stable, the same in every language: the anchor, the index and the help dialog use it. */
  readonly id: string;
  /** Short name for the index and the help dialog's chips. */
  readonly label: string;
  readonly title: string;
  readonly intro: string;
  readonly blocks: readonly ManualBlock[];
  /** The same section, condensed for the help dialog. */
  readonly help: readonly ManualBlock[];
};

export type Manual = {
  readonly title: string;
  readonly subtitle: string;
  readonly sections: readonly ManualSection[];
};

/** What the help dialog shows: a section without its long form. */
export type HelpSection = {
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly blocks: readonly ManualBlock[];
};
