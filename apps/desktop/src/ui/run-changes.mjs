import { useEffect, useState } from 'react';

const api = () => globalThis.window?.orqestra?.access;

// Per run in a project (main/access pendingByRun): the files that are in the folder and those that are not, read again
// whenever the main process says a run's files changed.
export function useRunChanges(projectId) {
  const [byRun, setByRun] = useState({});
  useEffect(() => {
    const a = api();
    if (!a?.pendingByRun || !projectId) return undefined;
    let live = true;
    const load = () => a.pendingByRun(projectId).then((v) => { if (live) setByRun(v || {}); }).catch(() => {});
    void load();
    const off = a.subscribe?.((event) => { if (event?.projectId === projectId) void load(); });
    return () => { live = false; off?.(); };
  }, [projectId]);
  return byRun;
}
