// Workspace Library in the window: the breadcrumb, sizes, dropped files and the line that says
// what an action did. The main process checks every name and path again (main/workspace/library.ts).

export function crumbs(folder) {
  const parts = String(folder || '').split('/').filter(Boolean);
  return [{ name: 'Project folder', path: '' }, ...parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }))];
}

export function parentOf(folder) {
  return String(folder || '').split('/').filter(Boolean).slice(0, -1).join('/');
}

export function sizeText(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v < 1024) return `${v} B`;
  if (v < 1024 ** 2) return `${Math.round(v / 1024)} kB`;
  if (v < 1024 ** 3) return `${(v / 1024 ** 2).toFixed(v < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(v / 1024 ** 3).toFixed(1)} GB`;
}

// The switch "every agent may read" applies when the Library is a folder the person granted on this computer; the
// app's own project folder is every agent's already. null: no switch.
export function librarySharing(workspaceView, accessView) {
  const dir = String(workspaceView?.direct?.dir || '').toLowerCase();
  const folder = dir && accessView?.folders?.find((f) => String(f.path).toLowerCase() === dir);
  return folder ? { folderId: folder.id, shared: folder.everyoneReads === true } : null;
}

// Says exactly what happened, with the names, so nobody has to guess what was done.
export function addedText(added, folder) {
  const where = folder ? `“${folder}”` : 'the project folder';
  if (!added?.length) return `Nothing was added to ${where}.`;
  const names = added.map((p) => p.split('/').pop());
  const renamed = names.filter((n) => /\s\(\d+\)(\.[^.]*)?$/.test(n));
  const list = names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
  return `Added ${names.length === 1 ? '1 file' : `${names.length} files`} to ${where}: ${list}.${renamed.length ? ` ${renamed.length === 1 ? 'One name was' : `${renamed.length} names were`} already taken, so a number was added; nothing was overwritten.` : ''}`;
}

// Files from a drop or a file input; folders dropped from the desktop are left out. On Windows a folder has no size; on
// macOS and Linux it has one, and only reading it fails. What cannot be read never stops the other files.
export async function readDropped(fileList, limit = 50) {
  const files = [...(fileList || [])].filter((f) => f && typeof f.arrayBuffer === 'function' && (f.size > 0 || f.type));
  let skipped = (fileList?.length || 0) - files.length + Math.max(0, files.length - limit);
  const out = [];
  const unreadable = [];
  for (const f of files.slice(0, limit)) {
    try { out.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }); } catch (e) {
      // Chromium says NotReadableError for a file that may not be read, NotFoundError for a folder.
      if (e?.name === 'NotReadableError') unreadable.push(f.name); else skipped += 1;
    }
  }
  return { files: out, skipped, unreadable };
}

// What a drop or a file choice left out, and why.
export function leftOutText({ skipped = 0, unreadable = [] }) {
  const parts = [];
  if (unreadable.length) {
    const list = unreadable.length <= 3 ? unreadable.join(', ') : `${unreadable.slice(0, 3).join(', ')} and ${unreadable.length - 3} more`;
    const one = unreadable.length === 1;
    parts.push(`Could not read ${list}, so ${one ? 'it was' : 'they were'} not added. Check that you may open the ${one ? 'file' : 'files'}.`);
  }
  if (skipped) parts.push(`${skipped} item${skipped === 1 ? ' was' : 's were'} left out (folders, or more than 50 at a time).`);
  return parts.join(' ');
}
