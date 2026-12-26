/** The key of a tagged message in `tagsForMessages`' map: `<accountId> <Message-ID>`. */
export function tagKey(accountId: string, messageId: string): string {
  return `${accountId} ${messageId}`;
}
