// The Play page remembers its editor between visits (reading the docs, reloading, a crashed tab).
// One entry per account in localStorage, dropped on logout. It holds the editor text and the saved
// strategy that text came from, if any: { source, base: { id, source } }.

const keyFor = (accountId) => `blobarena.editor.${accountId}`;

export function readDraft(accountId) {
  try {
    const data = JSON.parse(localStorage.getItem(keyFor(accountId)));
    if (!data || typeof data.source !== 'string' || !data.base || typeof data.base.source !== 'string') return null;
    const id = data.base.id;
    return {
      source: data.source,
      base: { id: typeof id === 'number' || typeof id === 'string' ? id : null, source: data.base.source },
    };
  } catch {
    return null;
  }
}

export function writeDraft(accountId, draft) {
  try {
    localStorage.setItem(keyFor(accountId), JSON.stringify(draft));
  } catch {
    // storage is full or blocked: the editor works as before, it just isn't remembered
  }
}

export function clearDraft(accountId) {
  try {
    localStorage.removeItem(keyFor(accountId));
  } catch {
    // nothing to clear
  }
}
