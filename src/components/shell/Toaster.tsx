"use client";

/**
 * The one place the app says "done", not just "failed".
 *
 * docs/03 §5 asks for Teal (success) and Terracotta (error) toasts; until now only errors were
 * surfaced, inline, and every successful status change, tag toggle, note save or delegation was
 * silent. This is a tiny context rather than a dependency: a bounded list, auto-dismiss, and
 * `useToast()` returns a no-op when no provider is mounted, so a component can adopt it without
 * its isolated tests needing the provider.
 */
import { tr } from "@/i18n/common";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type ToastTone = "success" | "error";

/** An inline action on a toast — used for "Anular" on a destructive action. */
export type ToastAction = { readonly label: string; readonly onClick: () => void };

type Toast = {
  readonly id: number;
  readonly message: string;
  readonly tone: ToastTone;
  readonly action?: ToastAction;
};

export type ToastApi = {
  readonly success: (message: string, action?: ToastAction) => void;
  readonly error: (message: string, action?: ToastAction) => void;
  readonly dismiss: (id: number) => void;
};

/** Long enough to read a short sentence, short enough not to pile up. */
const AUTO_DISMISS_MS = 5_000;
const MAX_VISIBLE = 4;

const NOOP: ToastApi = { success: () => {}, error: () => {}, dismiss: () => {} };

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { readonly children: ReactNode }) {
  const [toasts, setToasts] = useState<readonly Toast[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const push = useCallback(
    (message: string, tone: ToastTone, action?: ToastAction) => {
      const id = nextId.current;
      nextId.current += 1;
      setToasts((current) => {
        const next = [
          ...current,
          { id, message, tone, ...(action === undefined ? {} : { action }) },
        ];
        // The ones the cap evicts have their timers cleared (a slow leak and dead
        // dismiss calls before), and an action toast (the delete/complete undo) is never
        // auto-dismissed: an undo that vanishes after 5 s is no undo.
        for (const old of next.slice(0, Math.max(0, next.length - MAX_VISIBLE))) {
          const timer = timers.current.get(old.id);
          if (timer !== undefined) {
            clearTimeout(timer);
            timers.current.delete(old.id);
          }
        }
        return next.slice(-MAX_VISIBLE);
      });
      if (action === undefined) {
        timers.current.set(
          id,
          setTimeout(() => dismiss(id), AUTO_DISMISS_MS),
        );
      }
    },
    [dismiss],
  );

  useEffect(
    () => () => {
      for (const timer of timers.current.values()) clearTimeout(timer);
      timers.current.clear();
    },
    [],
  );

  const api = useMemo<ToastApi>(
    () => ({
      success: (message, action) => push(message, "success", action),
      error: (message, action) => push(message, "error", action),
      dismiss,
    }),
    [push, dismiss],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        className="torrelume-toasts"
        data-testid="toast-viewport"
        // Errors are assertive; successes are polite so they never interrupt a screen reader.
        aria-live="polite"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role={toast.tone === "error" ? "alert" : "status"}
            data-testid="toast"
            data-tone={toast.tone}
            className={`torrelume-toast panel border ${
              toast.tone === "error" ? "border-terracotta text-terracotta" : "border-teal text-teal"
            }`}
          >
            <span className="text-sm">{toast.message}</span>
            {toast.action === undefined ? null : (
              <button
                type="button"
                className="torrelume-toast__action touch-hit text-sm font-medium underline underline-offset-2 hover:no-underline"
                onClick={() => {
                  toast.action?.onClick();
                  dismiss(toast.id);
                }}
              >
                {toast.action.label}
              </button>
            )}
            <button
              type="button"
              aria-label={tr("Dismiss notification")}
              className="torrelume-toast__close touch-hit"
              onClick={() => dismiss(toast.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/** The toast API, or a no-op outside a provider (so isolated component tests stay simple). */
export function useToast(): ToastApi {
  return useContext(ToastContext) ?? NOOP;
}
