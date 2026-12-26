/**
 * A Realtime topic of its own for every subscription.
 *
 * The browser client is a singleton, and `RealtimeClient.channel(topic)` hands back the channel
 * already registered under that topic. `removeChannel` only marks a channel "leaving"; it leaves
 * the client's list when the server acknowledges the leave. So a component that unmounts and
 * mounts again within that round trip (the top bar moving between the home page and an `(admin)`
 * page, the Sala left and re-entered) would get the leaving channel back: `.on()` is accepted,
 * `.subscribe()` is a no-op, and when the ack lands the channel is torn down. The new mount then
 * holds a dead channel for the rest of the visit, while nothing says so.
 *
 * A counter suffix makes each mount's topic unique. For `postgres_changes` the topic is only a
 * name (the filter is in the `.on()` call), so nothing on the server depends on it.
 */
let issued = 0;

export function realtimeTopic(base: string): string {
  issued += 1;
  return `${base}:${issued}`;
}
