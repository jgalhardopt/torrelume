/**
 * The shell's glyphs: 16-unit strokes in `currentColor`, so the colour of the control
 * (muted, text or Teal for the current page) is the colour of its icon. Decorative only: every
 * control that shows one carries its own accessible name.
 */
import type { ReactNode } from "react";
import type { NavKey } from "./nav-items";

export type IconName = NavKey | "more" | "plus" | "chevron" | "phone" | "history";

const PATHS: Record<IconName, ReactNode> = {
  sala: (
    <>
      <rect x="2" y="2.5" width="5" height="5" rx="1" />
      <rect x="9" y="2.5" width="5" height="3" rx="1" />
      <rect x="9" y="7.5" width="5" height="6" rx="1" />
      <rect x="2" y="9.5" width="5" height="4" rx="1" />
    </>
  ),
  /* A speech bubble: the chat with Atlas. */
  atlas: <path d="M2.5 3.5h11v7h-6l-3.2 2.5V10.5H2.5z" strokeLinejoin="round" />,
  lista: <path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.5M2.5 8h.5M2.5 12h.5" strokeLinecap="round" />,
  canvas: (
    <>
      <circle cx="4" cy="4.5" r="2" />
      <circle cx="12" cy="6" r="2" />
      <circle cx="7" cy="12" r="2" />
      <path d="M5.9 5 10 5.6M10.8 7.6 8.2 10.5M4.7 6.4l1.4 3.8" />
    </>
  ),
  approvals: (
    <>
      <path d="M8 1.8 13 3.8v4c0 3-2.2 5.2-5 6.4-2.8-1.2-5-3.4-5-6.4v-4z" strokeLinejoin="round" />
      <path d="m5.6 8 1.7 1.7 3.2-3.4" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  inbox: (
    <>
      <path d="M1.8 9.2h3.1l1 1.7h4.2l1-1.7h3.1" strokeLinejoin="round" />
      <path d="M1.8 9.2 3.6 3h8.8l1.8 6.2v3.4H1.8z" strokeLinejoin="round" />
    </>
  ),
  calendario: (
    <>
      <rect x="2" y="3" width="12" height="11" rx="1.5" />
      <path d="M2 6.5h12M5.5 1.8v2.4M10.5 1.8v2.4" strokeLinecap="round" />
    </>
  ),
  activity: (
    <path d="M1.8 8h2.6l1.8-4.5 3.4 9 1.8-4.5h2.8" strokeLinecap="round" strokeLinejoin="round" />
  ),
  analytics: <path d="M2.5 13.5h11M4.5 11V8M8 11V4.5M11.5 11V6.5" strokeLinecap="round" />,
  sentinela: (
    <>
      <path d="M1.8 8s2.3-4.3 6.2-4.3S14.2 8 14.2 8s-2.3 4.3-6.2 4.3S1.8 8 1.8 8z" />
      <circle cx="8" cy="8" r="1.9" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.3" />
      <path d="m10.2 10.2 3.6 3.6" strokeLinecap="round" />
    </>
  ),
  settings: (
    <>
      <path d="M2 4.5h12M2 11.5h12" strokeLinecap="round" />
      <circle cx="6" cy="4.5" r="1.7" />
      <circle cx="10.5" cy="11.5" r="1.7" />
    </>
  ),
  manual: (
    <>
      <path d="M3 2.8h7.5l2.5 2.5v7.9H3z" strokeLinejoin="round" />
      <path d="M5.5 7h5M5.5 9.5h5" strokeLinecap="round" />
    </>
  ),
  correio: (
    <>
      <rect x="2" y="3.5" width="12" height="9" rx="1.2" />
      <path d="m2.5 4.5 5.5 4.3 5.5-4.3" strokeLinejoin="round" />
    </>
  ),
  /* A person: Contactos. */
  contactos: (
    <>
      <circle cx="8" cy="5.5" r="2.6" />
      <path d="M2.8 13.8c.6-2.6 2.7-4.1 5.2-4.1s4.6 1.5 5.2 4.1" strokeLinecap="round" />
    </>
  ),
  /* A handset: one tap to call, on the contact rows. */
  phone: (
    <path
      d="M4.2 2.2h2l1 2.8-1.4 1a7.5 7.5 0 0 0 4.2 4.2l1-1.4 2.8 1v2c0 .7-.6 1.3-1.3 1.3A10.6 10.6 0 0 1 2.9 3.5c0-.7.6-1.3 1.3-1.3z"
      strokeLinejoin="round"
    />
  ),
  more: (
    <>
      <circle cx="3.5" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  plus: <path d="M8 3v10M3 8h10" strokeLinecap="round" />,
  /* Chamadas (the call history) on the phone's Atlas header. */
  history: (
    <path
      d="M2.8 8a5.2 5.2 0 1 0 1.5-3.7M2.6 2.6v2.6h2.6M8 5.2V8l1.9 1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  chevron: <path d="m4.5 6.5 3.5 3.5 3.5-3.5" strokeLinecap="round" strokeLinejoin="round" />,
};

export function NavIcon({ name, className = "size-4" }: { name: IconName; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={`${className} shrink-0 fill-none stroke-current stroke-[1.4]`}
    >
      {PATHS[name]}
    </svg>
  );
}
