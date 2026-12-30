/**
 * A note or a report moved between Documents and Money. The two are separate lists on the same panel, and
 * money is not in Realtime, so whoever moved it tells the others on this page.
 */
const EVENT = "torrelume:money-filed";

export const announceFiled = (): void => void window.dispatchEvent(new Event(EVENT));

export function onFiled(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
