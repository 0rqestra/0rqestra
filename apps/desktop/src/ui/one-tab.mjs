// The web app in two tabs of one browser. Both keep the projects in the same localStorage and each saves its own copy,
// so one tab's save replaced what the other had added, and account sync, whose state the tabs share too, could take a
// chat missing from one tab's copy for one that was deleted. So one tab is in use at a time, as in WhatsApp Web: a tab
// that opens takes over, and the tab it took over from stops saving and syncing and says that Orqestra is open in
// another tab. "Use here" takes it back by reloading, so it starts from what the other tab saved.
export const TAB_CHANNEL = 'orqestra-tab';

// Says on the channel that this tab is now the one in use, and calls onTakenOver (once) when another tab says so.
// Returns a function that stops listening. Without a channel (an old browser) the save stamps below still apply.
export function watchTabs({ channel, id, onTakenOver }) {
  if (!channel || typeof channel.postMessage !== 'function') return () => {};
  let taken = false;
  const heard = (event) => {
    const data = event?.data;
    if (taken || !data || data.type !== 'open' || !data.id || data.id === id) return;
    taken = true;
    onTakenOver();
  };
  channel.addEventListener('message', heard);
  try { channel.postMessage({ type: 'open', id }); } catch { /* a closed channel: the save stamps still apply */ }
  return () => {
    channel.removeEventListener('message', heard);
    try { channel.close(); } catch { /* already closed */ }
  };
}

// A tab can miss that message: one frozen in the background (as phones do) or brought back with the Back button wakes up
// believing it is still in use. So each save is stamped with the tab that made it and when that tab opened, and before a
// save a tab reads the stamp. A newer tab's stamp since this tab last read or saved means the newer tab is in use: this
// one hands over instead of saving over it. An older tab's stamp is the last save it made before it heard of the newer
// tab, which started from what was saved before it: the newer tab saves on.
export const WRITE_KEY = 'orqestra-ui-write';

export function readWrite(storage) {
  try { return storage?.getItem(WRITE_KEY) ?? null; } catch { return null; }
}

// `tab` is { id, opened } (opened: when the tab opened, in ms); `known` the stamp this tab read or wrote last.
export function writtenByNewer(storage, known, tab) {
  const now = readWrite(storage);
  if (!now || now === known) return false;
  const [opened, id] = now.split(':');
  const theirs = Number(opened);
  if (!Number.isFinite(theirs) || !id || id === tab.id) return false;
  return theirs > tab.opened || (theirs === tab.opened && id > tab.id);
}

// Stamps a save by this tab; returns the stamp to keep as `known`.
export function stampWrite(storage, tab, count) {
  const stamp = `${tab.opened}:${tab.id}:${count}`;
  storage.setItem(WRITE_KEY, stamp);
  return stamp;
}
