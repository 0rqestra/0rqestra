// What the group chat panel (BridgePanel in TeamBridge.jsx) shows: who is in the project with their status, and
// the team chat. Everything else the bridge knows (reserved files, shared tasks, the task register, active work,
// the repository, the checklist) stays in the data and in the places that use it; it is only not listed here.
import { memberStatus, STATUS_TEXT } from './teams-ui.mjs';

export const BRIDGE_PANEL_SECTIONS = ['People', 'Team chat'];

// The member rows above the chat: name, "you" for this person, and the online status in words.
export function memberRows(view, team, project) {
  return (team?.members || []).map((m) => {
    const status = memberStatus(view, project.id, m.userId);
    return { userId: m.userId, name: m.name, you: m.userId === view.userId, status, statusText: STATUS_TEXT[status] || status };
  });
}
