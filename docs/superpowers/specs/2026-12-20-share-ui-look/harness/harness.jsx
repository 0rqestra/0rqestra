import React from 'react';
import { createRoot } from 'react-dom/client';
import { AreasSection } from './Areas.jsx';

const sara = { userId: 'u1', name: 'Sara', you: false, titles: ['Draw tiles', 'Fix scrolling'], since: null };
const jonas = { userId: 'u2', name: 'Jonas', you: false, titles: ['Plan the engine split'], since: null };
const area = (key, name, extra = {}) => ({ key, name, purpose: '', status: 'active', needsHelp: false, needsHelpReason: '', handoffText: '', handoffByName: '', interfaceText: '', decisions: [], version: 1, folders: [key + '/'], position: 0, ...extra });
const areas = [
  area('docs', 'Docs', { purpose: 'Guides and the readme.' }),
  area('map', 'Map', { purpose: 'The tile map and its editor.', handoffText: 'Tiles load, scrolling is still jumpy.' }),
  area('engine', 'Engine', { purpose: 'Rules and game loop.' }),
  area('art', 'Art', { purpose: 'Sprites and sound.', needsHelp: true, needsHelpReason: 'Sprite sheet is late' }),
  area('sound', 'Sound', { status: 'paused' }),
];
const dots = { areas: [
  { key: 'docs', working: [], planned: [], needsHelp: false, ownerless: false },
  { key: 'map', working: [sara], planned: [], needsHelp: false, ownerless: false },
  { key: 'engine', working: [], planned: [jonas], needsHelp: false, ownerless: false },
  { key: 'art', working: [], planned: [], needsHelp: true, ownerless: false },
  { key: 'sound', working: [], planned: [], needsHelp: false, ownerless: true },
], whole: [sara, { userId: 'me', name: 'Eva', you: true, titles: [], since: null }], other: { working: [jonas], planned: [] } };
const shares = [
  { id: 's1', areaKey: 'map', name: 'Sara', at: '2026-12-19T14:05:00Z', note: 'Tiles now load from the cache', files: ['map/tiles.ts', 'map/Kartor och skisser/Östra delen.png', 'map/läs mig.md'], removed: 1, unnamed: 0, held: 2, transport: 'cloud' },
  { id: 's2', areaKey: 'docs', name: 'Eva', at: '2026-12-18T09:30:00Z', note: '', files: Array.from({ length: 11 }, (_, i) => `docs/guide-${i + 1}.md`), removed: 0, unnamed: 4, held: 0, transport: 'cloud' },
  { id: 's3', areaKey: 'gone', name: 'Jonas', at: '2026-12-17T10:00:00Z', note: 'Old area', files: [], removed: 0, unnamed: 0, held: 0, transport: 'cloud' },
];
const base = { id: 'p1', areas, areaDots: dots, shares, workspace: { kind: 'managed', status: 'ready' }, link: { localProjectId: 'local1' }, canConfigureWorkspace: false };
const team = (role = 'member') => ({ isOwner: false, members: [{ isYou: true, role }, { isYou: false, role: 'owner' }] });

const MB = 1024 * 1024;
const plan = { toSend: [{ path: 'map\\Kartor och skisser\\Östra delen.png', size: 3 * MB }, { path: 'map/läs mig – åäö.md', size: 2000 }, { path: 'map/tiles.ts', size: 8000 }], bytes: 3 * MB + 10000, toRemove: ['map/old.ts'],
  withheld: [{ path: 'map/.env', why: 'secret' }, { path: 'map/node_modules/x/index.js', why: 'dependency' }, { path: 'map/config.txt', why: 'has-key' }], tooLarge: [{ path: 'map/video/Intro film.mov', size: 31 * MB }], clashes: ['map/shared.ts'], blocked: null };
const lines = (...t) => t.map((x, i) => ({ kind: x[0], text: x[1] }));
const preview = { id: 'pv1', files: [
  { path: 'map/tiles.ts', state: 'changed', diff: { added: 3, removed: 1, cut: false, binary: false, lines: lines(['same', 'const a = 1;'], ['del', 'load(old)'], ['add', 'load(cache)'], ['add', 'warm()'], ['add', 'done()'], ['same', 'export {}']) } },
  { path: 'map/Östra delen.png', state: 'new', diff: { binary: true } },
  { path: 'map/scroll.ts', state: 'conflict', why: 'Sara changed it in the live copy and so did you.', diff: { added: 2, removed: 2, cut: true, binary: false, lines: lines(['same', 'x'], ['del', 'a'], ['del', 'b'], ['add', 'c'], ['add', 'd']) } },
  { path: 'map/readme.md', state: 'same' },
  { path: 'map/secret.key', state: 'refused', why: 'A key or credential file.' },
] };

const q = new URLSearchParams(location.search);
const s = q.get('s') || 'list';
const mode = q.get('plan') || 'ok';
window.orqestra = { teams: {
  sharePlan: async () => { if (mode === 'slow') return new Promise(() => {}); if (mode === 'blocked') return { id: 'x', plan: { ...plan, toSend: [], bytes: 0, blocked: 'The live copy is not ready yet. Try again in a minute.' } }; if (mode === 'empty') return { id: 'x', plan: { toSend: [], toRemove: [], bytes: 0, withheld: [], tooLarge: [], clashes: [], blocked: null } }; return { id: 'x', plan }; },
  shareSend: async () => ({ sent: ['a', 'b', 'c'], removed: ['d'], clashes: ['map/shared.ts'], pending: false, announced: true, failed: null }),
  applyPreview: async () => preview, applyRun: async () => ({ applied: ['map/tiles.ts'], keptBoth: [], keptMine: ['map/scroll.ts'], stale: [], refused: [], backup: true }),
  areaFocus: async () => null, areaNotes: async () => ({}),
} };
const notify = (m) => { const d = document.getElementById('toast'); d.textContent = m; };
const variants = {
  list: [['', base, team()]],
  reasons: [
    ['Not in Cloud', { ...base, workspace: { kind: 'git', status: 'ready' } }, team()],
    ['No local folder', { ...base, link: {} }, team()],
    ['Viewer', base, team('viewer')],
    ['Area without folders', { ...base, areas: areas.map((a) => ({ ...a, folders: [] })) }, team()],
  ],
};
function App() {
  const v = variants[s] || variants.list;
  return <main style={{ maxWidth: 820, margin: '16px auto', padding: 12 }}>
    {v.map(([label, p, t]) => <div key={label}>{label && <h2 style={{ fontSize: 14, opacity: .7 }}>{label}</h2>}<AreasSection team={t} project={p} focus={null} manager={null} onView={() => {}} notify={notify}/></div>)}
    <div id="toast" role="status" style={{ marginTop: 8, opacity: .7 }}/>
  </main>;
}
createRoot(document.getElementById('root')).render(<App/>);
