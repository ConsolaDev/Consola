/**
 * What each side chat's row calls it: its title, numbered where several share one. The Side chats
 * tab names its tabs the same way (conversation-ui's `tabLabels`), so a row and the tab it opens
 * read alike; the rule is repeated here because the panel never loads the conversation's view.
 */
export function sideChatLabels(sideChats: ReadonlyArray<{ title: string }>): readonly string[] {
  const counts = new Map<string, number>();
  for (const chat of sideChats) counts.set(chat.title, (counts.get(chat.title) ?? 0) + 1);
  const seen = new Map<string, number>();
  return sideChats.map((chat) => {
    if ((counts.get(chat.title) ?? 0) < 2) return chat.title;
    const nth = (seen.get(chat.title) ?? 0) + 1;
    seen.set(chat.title, nth);
    return `${chat.title} ${nth}`;
  });
}
