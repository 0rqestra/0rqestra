// Keeps the open project's hosted apps in view (verified-delivery-watch.mjs), also with the preview closed.
import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { newMemory, repairNow, watchOnce } from './verified-delivery-watch.mjs';

const EVERY = 20_000;

// Whether paid, metered API usage is allowed. Unknown counts as allowed: then no repair starts by itself.
const metered = async () => {
  try {
    return (await globalThis.window?.orqestra?.team?.metered?.()) !== false;
  } catch {
    return true;
  }
};

export function useVerifiedDelivery({ projectId, apps, ...options }) {
  const api = globalThis.window?.orqestra?.hosting;
  const teams = globalThis.window?.orqestra?.teams;
  const live = teams?.live;
  const [state, setState] = useState({ projectId: null, seen: {} });
  const memory = useRef({ ...newMemory(), outbox: new Map() });
  const latest = useRef(null);
  latest.current = { projectId, apps, ...options };
  const looking = useRef(false);

  // A message for a project's chat, held until that project is the open one and its Manager is free.
  const flush = useCallback(() => {
    const now = latest.current;
    const text = memory.current.outbox.get(now.projectId);
    if (!text || !now.canSend) return;
    memory.current.outbox.delete(now.projectId);
    now.send(text);
  }, []);

  // The shared workspace's history, to put back a file the server lacked (the desktop app; the web has none).
  const files = useMemo(() => (teams?.workspaceHistory && teams?.restoreWorkspaceFile ? {
    history: async (id) => (await teams.workspaceHistory(id)).entries,
    restore: (id, rel, sha) => teams.restoreWorkspaceFile(id, rel, sha),
  } : null), [teams]);

  const context = useCallback((now, payPerUse = true) => ({
    api, live, files, memory: memory.current, autoRepair: now.autoRepair, maxRepairs: now.maxRepairs, startsItself: now.startsItself, canEdit: now.canEdit, paid: now.paid || payPerUse, stalled: now.stalled,
    canSend: now.canSend && !memory.current.outbox.has(now.projectId),
    send: (text) => { memory.current.outbox.set(now.projectId, text); flush(); },
  }), [api, live, files, flush]);

  const look = useCallback(async () => {
    if (looking.current) return;
    looking.current = true;
    try {
      flush();
      const payPerUse = await metered();
      const now = latest.current;
      const seen = await watchOnce(now.apps, context(now, payPerUse));
      if (latest.current.projectId === now.projectId) setState({ projectId: now.projectId, seen });
    } finally {
      looking.current = false;
    }
  }, [context, flush]);

  const which = apps.map((a) => a.id).join(',');
  useEffect(() => {
    if (!api || !which) return undefined;
    void look();
    const timer = setInterval(() => void look(), EVERY);
    return () => clearInterval(timer);
  }, [api, projectId, which, options.canSend, look]);

  const repair = useCallback(async (appId) => {
    const now = latest.current;
    const app = now.apps.find((a) => a.id === appId);
    if (!app) return;
    await repairNow(app, context(now));
    await look();
  }, [context, look]);

  // Attempts counted from the start again, at the person's word.
  const retry = useCallback(async (appId) => {
    const app = latest.current.apps.find((a) => a.id === appId);
    if (!app) return;
    await api?.repairReset(app.id, app.shared).catch(() => undefined);
    for (const key of memory.current.plans.keys()) if (key.startsWith(`${app.id}:`)) memory.current.plans.delete(key);
    await repair(appId);
  }, [api, repair]);

  return { seen: state.projectId === projectId ? state.seen : {}, repair, retry };
}
