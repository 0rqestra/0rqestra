import React, { useState } from 'react';
import { askConfirm } from './Confirm.jsx';
import { emptyTeams, errorText, removeEmptyTeam, removeTeamQuestion } from './teams-ui.mjs';

// The person's own teams with no project left, each with Remove. Shown in Settings → Account, and in the New project wizard
// when the 20-team limit stops it.
export function EmptyTeams({ view, onView }) {
  const api = typeof window !== 'undefined' ? window.orqestra?.teams : null;
  const teams = emptyTeams(view);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  if (!api?.deleteTeam || (!teams.length && !error)) return null;
  const remove = async (team) => {
    if (!await askConfirm(removeTeamQuestion(team), { confirm: 'Remove team', danger: true })) return;
    setBusy(team.id);
    setError('');
    try { await removeEmptyTeam(api, team, onView); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(''); }
  };
  return <div className="empty-teams">
    <h4>Teams without projects</h4>
    <p className="settings-note">An account can own a limited number of teams, and each new cloud or shared project uses one. Removing an empty team frees a place.</p>
    {teams.map((team) => <div className="settings-row" key={team.id}>
      <span><strong>{team.name}</strong><small>{team.others.length ? `With ${team.others.map((m) => m.name).join(', ')}` : 'Only you'}</small></span>
      <button type="button" className="shell-button" disabled={Boolean(busy)} aria-label={`Remove the team ${team.name}`} onClick={() => void remove(team)}>{busy === team.id ? 'Removing…' : 'Remove'}</button>
    </div>)}
    {error && <p role="alert">{error}</p>}
  </div>;
}
