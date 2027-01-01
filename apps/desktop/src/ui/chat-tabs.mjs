// What the right-click menu on a chat tab offers. Closing needs another tab to fall back on.
export function tabMenuItems(tabCount) {
  return [
    { id: 'rename', label: 'Rename', hint: 'F2' },
    ...(tabCount > 1 ? [{ id: 'close', label: 'Close tab', title: 'The chat and its work stay in Activity' }] : []),
    { id: 'new', label: 'New chat' },
  ];
}

// A tab's name after renaming: trimmed, at most 50 characters, and null when nothing is left (keep the old name).
export function cleanTabName(text) {
  const name = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 50).trim();
  return name || null;
}
