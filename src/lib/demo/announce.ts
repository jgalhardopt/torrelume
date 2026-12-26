/** Browser only: asks the demo banner to say that something is not in the demo. */
export const DEMO_REFUSAL_EVENT = "torrelume-demo-refused";

export function announceDemoRefusal(): void {
  window.dispatchEvent(new Event(DEMO_REFUSAL_EVENT));
}
