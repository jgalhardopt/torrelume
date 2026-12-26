import { tr } from "@/i18n/common";
import Image from "next/image";
import Link from "next/link";

/**
 * The app's mark next to its name, always linking back to the canvas ("/"). Used in `TopBar.tsx`
 * and the login page.
 *
 * The mark is drawn here, as in `public/brand/mark.svg`: a T that is a watchtower, with its light at the
 * crossing and three points in its beam. An install with a logo of its own names it in `NEXT_PUBLIC_LOGO_URL` at build time (a file under `public/`, such as
 * `/brand/logo.png`); it is drawn at the height of the bar, whatever its proportions.
 *
 * The visible name is `aria-hidden` or absent, and the mark is silent: a screen reader hears the
 * name once, at every width.
 *
 * `compact` is the top bar's version: the mark only, with the name for screen readers. The bar now
 * carries every destination, and at 60rem the name's 150 px were what stood between the nav and
 * the search and New controls. The login page keeps the mark and the name.
 */
export interface WordmarkProps {
  readonly compact?: boolean;
}

const NAME = tr("{app}");

/** Only a path on this host: the CSP lets no other image in. */
const logoUrl = (): string | null => {
  const value = process.env.NEXT_PUBLIC_LOGO_URL?.trim() ?? "";
  return /^\/[^/\\\s]\S*$/.test(value) ? value : null;
};

function Mark({ className }: { readonly className: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="32 8 468 476"
      fill="none"
      className={className}
      data-testid="app-mark"
    >
      <path d="M293 145L432 50M293 239L432 334" strokeWidth="26" className="stroke-teal-dim" />
      <path
        d="M148.5 160H44a8 8 0 0 0-8 8v48a8 8 0 0 0 8 8H148.5A82 82 0 0 1 148.5 160ZM299.5 160H407.6A58 58 0 0 0 407.6 224H299.5A82 82 0 0 0 299.5 160ZM182.2 262.5L159 472Q158 480 166 480H282Q290 480 289 472L265.8 262.5A82 82 0 0 1 182.2 262.5Z"
        className="fill-teal"
      />
      <circle cx="224" cy="192" r="62" className="fill-orange" />
      <circle cx="432" cy="50" r="38" className="fill-text" />
      <circle cx="456" cy="192" r="40" className="fill-text" />
      <circle cx="432" cy="334" r="38" className="fill-text" />
    </svg>
  );
}

export function Wordmark({ compact = false }: WordmarkProps) {
  const logo = logoUrl();
  // The mark is square, so it stands a little taller than a logo with a name in it.
  const markSize = compact ? "h-6 w-auto sm:h-7 wide:h-8" : "h-6 w-auto sm:h-8";
  const logoSize = compact ? "h-5 w-auto sm:h-6 wide:h-7" : "h-5 w-auto sm:h-7";
  return (
    <Link
      href="/"
      title={compact ? NAME : undefined}
      className="text-text hover:text-teal-dim focus-visible:ring-teal control pointer-coarse:min-w-11 inline-flex shrink-0 items-center gap-2 rounded-control outline-none transition-colors focus-visible:ring-2"
    >
      {logo === null ? (
        <Mark className={markSize} />
      ) : (
        <Image src={logo} alt="" width={1024} height={533} priority className={logoSize} />
      )}
      <span className="sr-only">{NAME}</span>
      {compact ? null : (
        <span
          aria-hidden="true"
          className="hidden text-base font-semibold whitespace-nowrap sm:inline"
        >
          {NAME}
        </span>
      )}
    </Link>
  );
}
