// Earlier versions of an answer, as in ChatGPT and Claude: Retry and Edit keep what they replace, and ‹ 2/2 › under the
// message goes back to it. Before, Retry and Edit threw the old answer away.
//
// A turn is a user message and everything after it. The chat's messages hold the version that is shown; the turn's
// user message keeps the others in `versions` (each a list of messages, oldest first) and its own place among them in
// `version`. Switching swaps the shown turn with the chosen one, so nothing is copied and nothing is lost.
export const MAX_VERSIONS = 20;

const plain = (m) => { const copy = { ...m }; delete copy.versions; delete copy.version; return copy; };
const place = (m, others) => (Number.isInteger(m?.version) ? Math.min(Math.max(m.version, 0), others.length) : others.length);

// Every version of the turn that starts at messages[index], oldest first, the shown one included.
function allVersions(messages, index) {
  const user = messages[index];
  const others = Array.isArray(user.versions) ? user.versions.filter((v) => Array.isArray(v) && v[0]?.kind === 'user') : [];
  const at = place(user, others);
  return [...others.slice(0, at), [plain(user), ...messages.slice(index + 1)], ...others.slice(at)];
}

// What the new user message of a Retry or an Edit carries, so the turn it replaces stays one click away: every version
// so far, and its own place after them. The oldest go first when there are more than MAX_VERSIONS.
export function keepVersions(messages, index) {
  const user = Array.isArray(messages) ? messages[index] : null;
  if (!user || user.kind !== 'user') return {};
  const kept = allVersions(messages, index).slice(-(MAX_VERSIONS - 1));
  return { versions: kept, version: kept.length };
}

// The chat with version `to` of the turn at `index` shown. Anything out of range leaves the chat as it is.
export function showVersion(messages, index, to) {
  const user = Array.isArray(messages) ? messages[index] : null;
  if (!user || user.kind !== 'user' || !Array.isArray(user.versions) || !user.versions.length) return messages;
  const list = allVersions(messages, index);
  if (!Number.isInteger(to) || to < 0 || to >= list.length || to === place(user, list.slice(1))) return messages;
  const chosen = list[to];
  return [...messages.slice(0, index), { ...chosen[0], versions: list.filter((_, k) => k !== to), version: to }, ...chosen.slice(1)];
}

// Where each turn with versions shows ‹ n/m ›: under the answer when every version asks the same thing (Retry), under
// the question when one was edited. Returns messageId → { index, at, count }, index being the turn's user message.
export function versionRows(messages) {
  const rows = new Map();
  const list = Array.isArray(messages) ? messages : [];
  list.forEach((m, index) => {
    const others = m?.kind === 'user' && Array.isArray(m.versions) ? m.versions.filter((v) => Array.isArray(v) && v[0]?.kind === 'user') : [];
    if (!others.length) return;
    const info = { index, at: place(m, others), count: others.length + 1 };
    const sameQuestion = others.every((v) => v[0].text === m.text);
    let end = list.findIndex((x, k) => k > index && x?.kind === 'user');
    if (end < 0) end = list.length;
    const answer = list.slice(index + 1, end).find((x) => x?.kind === 'assistant');
    rows.set(sameQuestion && answer ? answer.id : m.id, info);
  });
  return rows;
}
