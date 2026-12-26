import type { ReactNode } from "react";

/**
 * Shell for the auth surface: a single centred glass panel on deep black, with
 * a faint teal halo behind it. No top bar — there is nothing to navigate to
 * until the session exists.
 */
export default function AuthLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden px-6 py-16">
      <div
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-1/2 h-[36rem] w-[36rem] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-40 blur-3xl"
        style={{
          background:
            "radial-gradient(circle, color-mix(in oklab, var(--color-teal) 18%, transparent) 0%, transparent 70%)",
        }}
      />
      <div className="panel rounded-panel relative w-full max-w-md p-8 sm:p-10">{children}</div>
    </main>
  );
}
