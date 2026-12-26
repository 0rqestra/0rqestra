// Text and structure for the live view (LiveView.jsx): plain functions, tested without a window.
import { teamLinkFor } from './project-removal.mjs';

// Why what is changed here never reaches the shared project, or null when it does. While the live view is on, a
// partner's copy is read-only: without a word about it, applied changes look shared although they stay here.
export function localOnlyNote(view, localProjectId) {
  const link = teamLinkFor(view, localProjectId);
  if (!link || !view.sync?.[link.project.id]?.readOnly) return null;
  const members = link.team.members || [];
  if (members.find((m) => m.isYou)?.role === 'viewer') return 'You can view this project but not change it. Changes made on this computer stay here.';
  const owner = members.find((m) => m.role === 'owner')?.name || 'the owner';
  return `The live view is on, so only ${owner} changes the shared files. Changes made on this computer stay here until ${owner} turns it off (Live, then Turn off).`;
}

export const MODES = [
  { id: 'watch', label: 'Watch only', detail: 'Your partner can read and comment. Their ideas and edits are noted but never change your build.', partner: 'You can read and comment. Your ideas and edits are noted for the builder, but never change the build.' },
  { id: 'collaborate', label: 'Collaborate', detail: 'Ideas go to your queue and your Managers put them in when they do not collide with files in use. Edits wait for you.', partner: 'Your ideas go to the builder\'s queue and are put in when they do not collide with files in use. Edits you propose wait for the builder.' },
];

export function heading(view) {
  if (!view) return 'Live';
  const name = view.you?.isBuilder ? 'Du' : (view.builderName || 'Någon');
  return `${name} bygger · Live`;
}

export function modeLabel(mode) {
  return mode === 'collaborate' ? 'Collaborate' : mode === 'watch' ? 'Watch only' : 'Off';
}

const STATUS = {
  new: { mark: '+', text: 'New' },
  changed: { mark: '~', text: 'Changed' },
  deleted: { mark: '−', text: 'Removed' },
  same: { mark: '', text: '' },
};
export function statusInfo(status) {
  return STATUS[status] || STATUS.same;
}

export function ago(at, now = Date.now()) {
  if (!at) return '';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

// Folders first, files by name; a folder is open when it holds something unseen (or the person opened it).
export function defaultExpanded(entries) {
  const open = new Set();
  for (const e of entries) {
    if (e.status === 'same' && !e.unseen) continue;
    const parts = e.path.split('/');
    for (let i = 1; i < parts.length; i++) open.add(parts.slice(0, i).join('/'));
  }
  return open;
}

export function buildRows(entries, expanded) {
  const rows = [];
  const dirs = new Map();
  for (const e of entries) {
    const parts = e.path.split('/');
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join('/');
      const cur = dirs.get(d) || { changes: 0 };
      if (e.status !== 'same') cur.changes += 1;
      dirs.set(d, cur);
    }
  }
  const sorted = [...entries].sort((a, b) => {
    const pa = a.path.split('/');
    const pb = b.path.split('/');
    for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
      if (pa[i] === pb[i]) continue;
      const da = i < pa.length - 1;
      const db = i < pb.length - 1;
      if (da !== db) return da ? -1 : 1;
      return pa[i] < pb[i] ? -1 : 1;
    }
    return pa.length - pb.length;
  });
  const seen = new Set();
  for (const e of sorted) {
    const parts = e.path.split('/');
    let hidden = false;
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join('/');
      if (!seen.has(d)) {
        seen.add(d);
        if (!hidden) rows.push({ key: `d:${d}`, kind: 'dir', depth: i - 1, name: parts[i - 1], path: d, open: expanded.has(d), changes: dirs.get(d)?.changes || 0 });
      }
      if (!expanded.has(d)) hidden = true;
    }
    if (!hidden) rows.push({ key: `f:${e.path}`, kind: 'file', depth: parts.length - 1, name: parts[parts.length - 1], path: e.path, entry: e });
  }
  return rows;
}

const NOTE_STATUS = {
  noted: 'Noted',
  waiting: 'Waiting',
  merged: 'Put in',
  rejected: 'Declined',
  blocked: 'Waiting: collides',
};
export function noteStatusText(note) {
  if (note.status === 'blocked') return note.reason ? `Collides: ${note.reason.replace(/^Collides with /, '')}` : NOTE_STATUS.blocked;
  return NOTE_STATUS[note.status] || note.status;
}

export function noteKindText(kind) {
  return kind === 'comment' ? 'Comment' : kind === 'edit' ? 'Proposed edit' : 'Idea';
}

// A link the group chat can carry to a file or a line.
export function fileLink(path, line) {
  return `orq://file/${path.split('/').map(encodeURIComponent).join('/')}${line ? `#L${line}` : ''}`;
}
export function parseFileLink(text) {
  const m = /^orq:\/\/file\/([^#\s]+)(?:#L(\d{1,7}))?$/.exec(String(text || '').trim());
  if (!m) return null;
  try {
    return { path: m[1].split('/').map(decodeURIComponent).join('/'), line: m[2] ? Number(m[2]) : null };
  } catch {
    return null;
  }
}

export function queueSummary(counts) {
  const c = counts || {};
  const parts = [];
  if (c.waiting) parts.push(`${c.waiting} waiting`);
  if (c.blocked) parts.push(`${c.blocked} collide`);
  if (c.noted) parts.push(`${c.noted} noted`);
  if (c.merged) parts.push(`${c.merged} put in`);
  if (c.rejected) parts.push(`${c.rejected} declined`);
  return parts.join(' · ') || 'No ideas yet';
}
