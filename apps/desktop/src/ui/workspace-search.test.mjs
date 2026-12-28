import { describe, expect, it } from 'vitest';
import { markWords, readableText, searchIndex, searchWorkspace } from './workspace-search.mjs';

const project = {
  id: 'p1', name: 'Matloggen', chatId: 'live',
  messages: [{ kind: 'user', text: 'Spara blåbär i kylskåpet' }, { kind: 'assistant', text: 'En hemlig sökfras långt efter titeln.' }],
  chats: [{ id: 'live', title: 'Veckans mat', named: true, messages: [{ text: 'Gammal ersatt text' }] },
    { id: 'saved', title: 'Inköp', messages: [{ kind: 'assistant', text: 'Köp också havregryn' }] }],
};
const general = { id: 'general', name: 'Ask anything', chatId: 'c0', chats: [{ id: 'c0', title: 'En fråga' }], messages: [{ kind: 'user', text: 'Hur fungerar en cykel?' }] };

describe('sökning i hela arbetsytan', () => {
  it('hittar projekt samt öppna och sparade chattar i varje projekt', () => {
    const index = searchIndex([project, general]);
    expect(searchWorkspace(index, 'matloggen', 'project').map(r => r.projectId)).toEqual(['p1']);
    expect(searchWorkspace(index, 'havregryn').map(r => r.chatId)).toEqual(['saved']);
    expect(searchWorkspace(index, 'cykel').map(r => r.projectId)).toEqual(['general']);
    expect(index.filter(r => r.kind === 'project')).toHaveLength(1);
  });
  it('visar en chatt från New chat en gång, som chatt under Chats och inte som projekt', () => {
    const solo = { id: 'p9', name: 'Recipe for pancakes', standaloneChat: true, autoTitle: true, chatId: 'c9', chats: [{ id: 'c9', title: 'New chat' }],
      messages: [{ kind: 'user', text: 'Recipe for pancakes' }, { kind: 'assistant', text: 'Mix flour, milk and eggs.' }] };
    const index = searchIndex([project, solo]);
    const hits = searchWorkspace(index, 'pancakes');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: 'chat', projectId: 'p9', chatId: 'c9', projectName: 'Chats' });
    expect(searchWorkspace(index, '', 'project').map(r => r.projectId)).toEqual(['p1']);
    expect(searchWorkspace(index, 'flour', 'chat').map(r => r.projectId)).toEqual(['p9']);
  });
  it('visar en chatt från New chat med namnet i sidomenyn, också när den har bytt namn', () => {
    const renamed = { id: 'p8', name: 'Pancake notes', standaloneChat: true, autoTitle: false, chatId: 'c8', chats: [{ id: 'c8', title: 'New chat' }],
      messages: [{ kind: 'user', text: 'Recipe for pancakes' }, { kind: 'assistant', text: 'Mix flour, milk and eggs.' }] };
    const hits = searchWorkspace(searchIndex([renamed]), 'pancake');
    expect(hits.map(r => r.title)).toEqual(['Pancake notes']);
    // Utan namn: frågan, som förut.
    expect(searchWorkspace(searchIndex([{ ...renamed, name: '' }]), 'flour').map(r => r.title)).toEqual(['Recipe for pancakes']);
    // Chats i Ask anything behåller samtalens egna namn.
    const general = { id: 'general', kind: 'general', name: 'Chats', chatId: 'c1', chats: [{ id: 'c1', title: 'New chat' }], messages: [{ kind: 'user', text: 'Hello there' }] };
    expect(searchWorkspace(searchIndex([general]), 'hello').map(r => r.title)).toEqual(['Hello there']);
  });
  it('söker i aktuell meddelandetext i stället för en gammal kopia', () => {
    const index = searchIndex([project]);
    expect(searchWorkspace(index, 'hemlig sökfras')[0]).toMatchObject({ chatId: 'live', snippet: expect.stringContaining('hemlig sökfras') });
    expect(searchWorkspace(index, 'ersatt')).toEqual([]);
  });
  it('hittar flera ord oberoende av ordning, versaler och extra mellanslag', () => {
    const index = searchIndex([project]);
    expect(searchWorkspace(index, '  KYLSKÅPET   blåbär ')[0].chatId).toBe('live');
    expect(searchWorkspace(index, 'blåbär saknas')).toEqual([]);
  });
  it('prioriterar titelträffar och filtrerar mellan projekt och chattar', () => {
    const p = { ...general, messages: [{ text: 'Veckans mat' }] };
    const index = searchIndex([p, project]);
    expect(searchWorkspace(index, 'veckans')[0].chatId).toBe('live');
    expect(searchWorkspace(index, '', 'project').every(r => r.kind === 'project')).toBe(true);
    expect(searchWorkspace(index, '', 'chat')).toHaveLength(3);
  });
  it('behåller chattidentitet även när olika projekt har samma chattid', () => {
    const index = searchIndex([project, { ...project, id: 'p2' }]);
    const found = searchWorkspace(index, 'havregryn');
    expect(found).toHaveLength(2);
    expect(new Set(found.map(r => r.key)).size).toBe(2);
    expect(found.map(r => r.projectId)).toEqual(['p1', 'p2']);
  });
  it('lägger utdraget vid träffen även långt inne i en chatt och lämnar rå text säker för React', () => {
    const p = { ...project, messages: [{ text: `${'Tidigare meddelande. '.repeat(80)}<script>needle</script>` }] };
    const found = searchWorkspace(searchIndex([p]), 'needle');
    expect(found[0].snippet).toContain('<script>needle</script>');
    expect(found[0].snippet.startsWith('…')).toBe(true);
    expect(found[0].snippet.length).toBeLessThan(183);
  });
});

describe('läsbara utdrag och markerade träffar', () => {
  it('tar bort Markdown-tecken, länkadresser och diagramdata men behåller kod', () => {
    expect(readableText('Here is the plan:\n\n1. **Hero** with the *name*.\n2. `npm test` and [the docs](https://example.com).\n> Quote\n## Next')).toBe('Here is the plan:\n\n1. Hero with the name.\n2. npm test and the docs.\nQuote\nNext');
    expect(readableText('Numbers:\n```chart\n{"kind":"bar","x":["A"],"y":[1]}\n```\nDone')).toBe('Numbers:\n \nDone');
    expect(readableText('```js\nconst needle = 1;\n```')).toContain('const needle = 1;');
    expect(readableText('2 * 3 * 4 and snake_case_name')).toBe('2 * 3 * 4 and snake_case_name');
  });

  it('visar utdraget utan ** när svaret innehöll fetstil', () => {
    const p = { ...project, messages: [{ text: 'Here is the plan: 1. **Hero** with the name.' }] };
    const found = searchWorkspace(searchIndex([p]), 'hero');
    expect(found[0].snippet).toContain('1. Hero with the name.');
    expect(found[0].snippet).not.toContain('**');
  });

  it('markerar de sökta orden oavsett skiftläge, längsta ordet först', () => {
    expect(markWords('Build a small landing page for my Bakery.', 'bakery page')).toEqual([
      { text: 'Build a small landing ', hit: false }, { text: 'page', hit: true }, { text: ' for my ', hit: false }, { text: 'Bakery', hit: true }, { text: '.', hit: false },
    ]);
    expect(markWords('Kanelbullar och kanel', 'kanel kanelbullar').filter(p => p.hit).map(p => p.text)).toEqual(['Kanelbullar', 'kanel']);
    expect(markWords('Pris (1+1)', '(1+1)')).toEqual([{ text: 'Pris ', hit: false }, { text: '(1+1)', hit: true }]);
    expect(markWords('Text', '')).toEqual([{ text: 'Text', hit: false }]);
  });
});

import { searchActions } from './workspace-search.mjs';
import { readFileSync } from 'node:fs';

describe('actions in Ctrl+K', () => {
  const actions = [
    { id: 'new-chat', label: 'New chat' },
    { id: 'new-project', label: 'New project', words: 'create start' },
    { id: 'settings', label: 'Settings', words: 'preferences options account' },
    { id: 'theme', label: 'Switch to dark theme', words: 'appearance mode theme' },
    { id: 'sidebar', label: 'Hide sidebar' },
    { id: 'help', label: 'Help and keyboard shortcuts', words: 'keys' },
  ];
  const ids = (q) => searchActions(actions, q).map((a) => a.id);

  it('offers an action when every typed word starts a word of it', () => {
    expect(ids('set')).toEqual(['settings']);
    expect(ids('dark')).toEqual(['theme']);
    expect(ids('NEW')).toEqual(['new-chat', 'new-project']);
    expect(ids('new pro')).toEqual(['new-project']);
    expect(ids('prefer')).toEqual(['settings']);
    expect(ids('shortcuts')).toEqual(['help']);
  });

  it('offers nothing for an empty box or words that match no action', () => {
    expect(ids('')).toEqual([]);
    expect(ids('   ')).toEqual([]);
    expect(ids('bakery')).toEqual([]);
    expect(ids('ark')).toEqual([]);
    expect(searchActions(undefined, 'new')).toEqual([]);
  });

  it('shows at most four, so chats and projects stay in view', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ id: `a${i}`, label: `Open thing ${i}` }));
    expect(searchActions(many, 'open')).toHaveLength(4);
  });

  it('runs an action after the box closes, and only the All filter shows actions', () => {
    const dialog = readFileSync(new URL('./SearchDialog.jsx', import.meta.url), 'utf8');
    expect(dialog).toContain("const acts = useMemo(() => (kind === 'all' ? searchActions(actions, query) : []), [actions, query, kind]);");
    expect(dialog).toContain('const run = action => { onClose(); requestAnimationFrame(() => onAction?.(action.id)); };');
    expect(dialog).toContain("if (e.key === 'Enter') { e.preventDefault(); pick(items[selected]); }");
    const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
    expect(app).toContain('actions={paletteActions()}');
    expect(app).toContain('onAction={runAction}');
    for (const id of ['new-chat', 'new-project', 'friends', 'agents', 'settings', 'theme', 'sidebar', 'help']) expect(app).toContain(`if(id==='${id}')`);
  });
});
