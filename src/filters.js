function normalize(str) {
  return (str || '').toString().trim().toLowerCase();
}

/** Does a jid/name pair match a single filter entry (JID, phone, or name substring)? */
function matchesIdentity(jid, name, rawEntry, aliasJids = []) {
  const entry = normalize(rawEntry);
  if (!entry) return false;

  const jidNorm = normalize(jid);
  const nameNorm = normalize(name);
  const isPhoneEntry = /^\+?\d+$/.test(rawEntry.trim());
  const entryDigits = isPhoneEntry ? rawEntry.replace(/\D/g, '') : '';

  if (entry === jidNorm) return true;
  if (aliasJids.some((a) => normalize(a) === entry)) return true;

  if (isPhoneEntry && entryDigits) {
    // WhatsApp's @lid privacy layer means the same person can be identified
    // by a phone-number JID or an unrelated-looking @lid JID — checking
    // known aliases too means a phone-number filter still matches a message
    // whose stored participant happens to be the @lid form (or vice versa).
    for (const candidate of [jid, ...aliasJids]) {
      const digits = normalize(candidate).split('@')[0].replace(/\D/g, '');
      if (digits.includes(entryDigits)) return true;
    }
  }

  if (nameNorm && nameNorm.includes(entry)) return true;

  return false;
}

/**
 * Does this chat match one of the user's --chats filter entries?
 * An entry can be a JID ("...@s.whatsapp.net" / "...@g.us"), a phone number
 * (with or without "+"), or a (partial, case-insensitive) chat/group name.
 * An empty filter list means "no filter" -> everything matches.
 */
export function matchesChatFilter(jid, name, filterList, aliasesFor = () => []) {
  if (!filterList || filterList.length === 0) return true;
  return filterList.some((entry) => matchesIdentity(jid, name, entry, aliasesFor(jid)));
}

/**
 * Does this message's text contain any of the user's --keywords?
 * An empty keyword list always returns false (keyword cleanup is opt-in,
 * layered on top of age-based cleanup rather than replacing it).
 */
export function matchesKeywords(text, keywords) {
  if (!keywords || keywords.length === 0) return false;
  const t = normalize(text);
  if (!t) return false;
  return keywords.some((k) => t.includes(normalize(k)));
}

/**
 * Does this message match one of the user's --from filter entries?
 * Entries can be:
 *   "me" / "self"        -> only your own sent messages
 *   "others" / "not-me"  -> any message you didn't send (any author)
 *   a name/phone/JID     -> a specific contact's messages (works in groups
 *                           via the message's participant field, and in
 *                           1:1 chats via the chat's own JID)
 * An empty filter list means "no filter" -> everything matches.
 *
 * Name matching tries the known contact/chat name first, and falls back to
 * the message's own embedded `pushName` (the sender's self-set display
 * name) — this lets --from match by name even for someone who was never
 * saved as a contact, as long as they've sent at least one message.
 *
 * @param {{ fromMe: boolean, participant?: string|null, remoteJid: string, pushName?: string|null }} record
 * @param {string[]} filterList
 * @param {(jid: string) => string} nameFor  looks up a display name for a jid
 * @param {(jid: string) => string[]} aliasesFor  looks up known lid/pn aliases for a jid
 */
export function matchesAuthorFilter(record, filterList, nameFor, aliasesFor = () => []) {
  if (!filterList || filterList.length === 0) return true;

  const authorJid = record.fromMe ? null : record.participant || record.remoteJid;

  return filterList.some((rawEntry) => {
    const entry = normalize(rawEntry);
    if (entry === 'me' || entry === 'self' || entry === 'myself') return record.fromMe === true;
    if (entry === 'others' || entry === 'not-me' || entry === 'everyone-else') return record.fromMe === false;
    if (!authorJid) return false; // it's your own message and the entry wasn't "me"
    if (matchesIdentity(authorJid, nameFor(authorJid), rawEntry, aliasesFor(authorJid))) return true;
    if (record.pushName && normalize(record.pushName).includes(entry)) return true;
    return false;
  });
}
