"use client";

/**
 * "Print or save as PDF".
 *
 * No file is made on the server: it opens the browser's print dialog, where "Save as PDF" gives a
 * vector PDF with the `@media print` styles of `manual.css`. So a PDF is always a picture of the
 * manual as it is now, never an old binary in the repository.
 */
import { tr } from "@/i18n/manual";

export interface PrintButtonProps {
  readonly label?: string;
}

export function PrintButton({ label = tr("Print or save as PDF") }: PrintButtonProps) {
  return (
    <button
      type="button"
      data-testid="manual-print"
      onClick={() => window.print()}
      className="manual__print-button"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        className="size-4 shrink-0 fill-none stroke-current stroke-[1.4]"
      >
        <path d="M4.5 6V2.8h7V6" strokeLinejoin="round" />
        <path d="M4.5 12H3.2v-4h9.6v4h-1.3" strokeLinejoin="round" />
        <path d="M4.5 10h7v3.2h-7z" strokeLinejoin="round" />
      </svg>
      {label}
    </button>
  );
}
