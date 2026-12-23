// What the group chat panel (BridgePanel in TeamBridge.jsx) shows: who is in the project with their status, and
// the team chat. Everything else the bridge knows (reserved files, shared tasks, the task register, active work,
// the repository, the checklist) stays in the data and in the places that use it; it is only not listed here.
import { memberLabel, memberStatus, STATUS_TEXT } from './teams-ui.mjs';

export const BRIDGE_PANEL_SECTIONS = ['People', 'Team chat'];

// The member rows above the chat: the name the tree shows (display name, or @username without one), the username
// beside it when they differ, "you" for this person, and the online status in words.
export function memberRows(view, team, project) {
  return (team?.members || []).map((m) => {
    const status = memberStatus(view, project.id, m.userId);
    const label = memberLabel(view, m);
    const handle = m.name ? `@${m.name}` : '';
    return { userId: m.userId, name: m.name, label, handle: handle && handle !== label ? handle : '', you: m.userId === view.userId, status, statusText: STATUS_TEXT[status] || status };
  });
}
