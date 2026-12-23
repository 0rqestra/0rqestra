// Project settings, leaving and deleting a project (ProjectSettings.jsx): the words and the rules for what is shown. What is shown is only a help; the database
// decides who may do what (supabase/migrations/20261223110000_project_deletion.sql).

export const UNDERSTAND = "I understand that the project's cloud data and hosting will be permanently deleted.";

// Who the person is in this project: "solo" (not shared: theirs alone), "owner", "member" (editor) or "viewer".
export function roleIn(link) {
  if (!link) return 'solo';
  if (link.team.isOwner) return 'owner';
  return (link.team.members || []).find((m) => m.isYou)?.role === 'viewer' ? 'viewer' : 'member';
}
export const ROLE_TEXT = { solo: 'Only you have this project.', owner: 'You own this project.', member: 'You are an editor in this project.', viewer: 'You are a viewer in this project.' };

// Leaving is for everyone who does not own the project, and never for the one who does.
export const canLeave = (link) => Boolean(link) && !link.team.isOwner;
export const ownsProject = (link) => !link || link.team.isOwner === true;

// A project that names a shared project this computer has no link to is not the person's own to delete: they left it, were removed, or it is not connected here.
export function deletable(project, link) {
  if (link) return link.team.isOwner ? { kind: 'shared', project: link.project.id } : null;
  return project && !project.sharedProjectId && !project.standaloneChat ? { kind: 'solo', project: project.id, name: project.name } : null;
}

// Who the project can be offered to: editors. A viewer has to be made an editor first.
export const possibleOwners = (link) => (link?.team.isOwner ? (link.team.members || []).filter((m) => !m.isYou && m.role === 'member') : []);
export const offerFor = (view, link, direction) => (link && (view?.ownershipOffers || []).find((o) => o.teamId === link.team.id && o.direction === direction)) || null;
export const incomingOffers = (view) => (view?.status === 'signed_in' ? (view.ownershipOffers || []).filter((o) => o.direction === 'incoming') : []);

const size = (n) => (n >= 1048576 ? `${Math.round(n / 104857.6) / 10} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`);
const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;

// Step 2: exactly what goes, with what the server counted.
export function consequences(has, shared) {
  const h = has || {};
  return [
    ['Hosting', h.hosted ? `${many(h.hosted, 'hosted app is', 'hosted apps are')} stopped and removed. Every external link stops working.` : 'Nothing is hosted now. No link to this project will work again.'],
    ['Cloud files', h.files ? `${many(h.files, 'file', 'files')} (${size(h.bytes || 0)}) in the shared workspace, with its earlier versions.` : 'No files are stored in the cloud. Anything left there is removed.'],
    ['Project history', shared ? 'Group chat, checklist, tasks, briefs, handoffs and activity.' : 'The conversations in this project.'],
    ['Agent tree', shared ? 'The project’s agent trees and the Manager’s context, for every member.' : 'The project’s agent tree and its Manager’s context.'],
    ['Secrets', h.secrets ? `${many(h.secrets, 'secret', 'secrets')} saved for hosting.` : 'None are saved now.'],
    ['Deployment history', 'Every version, build log and runtime log.'],
    ['Shared resources', shared ? `Invitations, share links, file reservations and access for ${many(h.members || 1, 'member', 'members')}.` : 'Share links to this project.'],
  ];
}
export const KEPT = ['Your project folder and every file in it', 'Other members’ own files', 'The GitHub repository and its history', 'Your account, friends, other projects, saved agents, skills and connectors'];

// The name has to be typed exactly: no trimming, no other letter case.
export const nameMatches = (typed, name) => typeof typed === 'string' && typeof name === 'string' && name.length > 0 && typed === name;

// How far a deletion has come, in words.
export function deletionLine(d) {
  if (d.state === 'deleted') return { title: 'Project deleted', line: 'Nothing of it is left in the cloud. Files on your computer and on GitHub are kept.', tone: 'done' };
  if (d.state === 'cleanup_failed') return { title: 'Cleanup failed', line: 'The project is gone for everyone, but its hosting could not be removed from the server. Try again.', tone: 'failed' };
  if (d.state === 'cleanup_pending') return { title: 'Cleanup pending', line: d.hostingLeft ? 'The project is gone for everyone. Its hosting is removed when the server that ran it answers again.' : d.filesLeft ? 'The project is gone for everyone. Its last cloud files are removed while Orqestra is open.' : 'The project is gone for everyone. The last of its data is being removed.', tone: 'busy' };
  const stage = { hosting: 'Stopping hosting…', files: 'Cleaning cloud files…', data: 'Removing project data…' }[d.stage] || 'Removing project data…';
  return { title: 'Deleting project', line: stage, tone: 'busy' };
}

// What the notices show: deletions still going on or failed, and the ones that finished while the app was open.
export function shownDeletions(view, seen, hidden) {
  if (view?.status !== 'signed_in') return [];
  return (view.deletions || []).filter((d) => !hidden.has(`${d.id}:${d.state}`) && (d.state !== 'deleted' || seen.has(d.id)));
}

// Projects on this computer that name a shared project the person can no longer see: the server is asked whether they were deleted.
export function missingShared(projects, view) {
  if (view?.status !== 'signed_in' || view.loadProblem) return [];
  const known = new Set((view.teams || []).flatMap((t) => (t.projects || []).map((p) => p.id)));
  return [...new Set((projects || []).map((p) => p.sharedProjectId).filter((x) => typeof x === 'string' && !known.has(x)))];
}

// The workspace without several projects at once, and which one to show next.
export function withoutProjects(projects, ids, activeId, fallbackId) {
  const rest = projects.filter((p) => !ids.includes(p.id));
  return { projects: rest, activeId: ids.includes(activeId) ? fallbackId : activeId };
}
