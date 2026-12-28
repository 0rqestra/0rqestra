import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chatToMarkdown, downloadFile, downloadText, exportFileName, exportMessages, MAX_IMPORT_CHATS, parseImport, toAppChats } from './chat-io.mjs';

const claudeExport = JSON.stringify([
  { uuid: 'a', name: 'Fotosyntes', created_at: '2026-10-01T10:00:00Z', updated_at: '2026-10-01T10:05:00Z', chat_messages: [
    { sender: 'human', text: 'Vad är fotosyntes?', content: [{ type: 'text', text: 'Vad är fotosyntes?' }] },
    { sender: 'assistant', text: '', content: [{ type: 'text', text: 'Växter gör **socker** av ljus.' }, { type: 'tool_use', name: 'x' }] },
  ] },
  { uuid: 'b', name: '', created_at: '2026-11-01T10:00:00Z', chat_messages: [] },
]);

const gptExport = JSON.stringify([{ title: 'Matteprov', update_time: 1790000000, current_node: 'n4', mapping: {
  root: { id: 'root', message: null, parent: null, children: ['n1'] },
  n1: { id: 'n1', parent: 'root', children: ['n2'], message: { author: { role: 'system' }, content: { content_type: 'text', parts: ['hidden'] } } },
  n2: { id: 'n2', parent: 'n1', children: ['n3', 'x'], message: { author: { role: 'user' }, content: { content_type: 'text', parts: ['Hjälp mig med derivator'] } } },
  x: { id: 'x', parent: 'n2', children: [], message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['An older answer that was regenerated'] } } },
  n3: { id: 'n3', parent: 'n2', children: ['n4'], message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['Derivatan av x² är 2x.'] } } },
  n4: { id: 'n4', parent: 'n3', children: [], message: { author: { role: 'user' }, content: { content_type: 'multimodal_text', parts: [{ asset_pointer: 'file' }, 'Och x³?'] } } },
} }]);

describe('Exporting a chat', () => {
  // Seen on 2026-12-28: a reply with a plan was exported as its <orqestra-plan> tag with the plan's JSON.
  it('writes a reply as the chat shows it, without the markup that the app reads', () => {
    const plan = { goal: 'A padel booking page', tasks: [{ id: 't1', title: 'Build the page', role: 'Developer', goal: 'Make it' }, { id: 't2', title: 'Check it', role: 'Reviewer', goal: 'Review it' }] };
    const question = { question: 'Which city?', options: [{ label: 'Stockholm' }, { label: 'Malmö', description: 'In the south' }] };
    const [planned, asked, noted, requested, made] = exportMessages([
      { kind: 'assistant', status: 'done', text: `Here is the plan.\n\n<orqestra-plan>${JSON.stringify(plan)}</orqestra-plan>` },
      { kind: 'assistant', status: 'done', text: `One thing first.\n\n<orqestra-question>${JSON.stringify(question)}</orqestra-question>` },
      { kind: 'assistant', status: 'done', text: 'Noted.<!-- only for the app -->\n\n<orqestra-remember>The user lives in Lund.</orqestra-remember>' },
      { kind: 'assistant', status: 'done', text: '<orqestra-plan-request>{"brief":"A site for the bakery"}</orqestra-plan-request>' },
      { kind: 'assistant', status: 'done', text: '<orqestra-plan-request>{"brief":"A site for the bakery"}</orqestra-plan-request>', planning: { status: 'done', plan } },
    ]);
    expect(planned.text).toBe('Here is the plan.\n\n**Plan: A padel booking page**\n\n1. Build the page (Developer)\n2. Check it (Reviewer)');
    expect(asked.text).toBe('One thing first.\n\n**Which city?**\n\n- Stockholm\n- Malmö: In the south');
    expect(noted.text).toBe('Noted.\n\n_Remembered: The user lives in Lund._');
    expect(requested.text).toBe('**Plan requested:** A site for the bakery');
    expect(made.text).toContain('**Plan: A padel booking page**');
    for (const m of [planned, asked, noted, requested, made]) expect(m.text).not.toMatch(/orqestra-|<!--|\{"/);
  });

  it('writes readable Markdown that Orqestra reads back exactly', () => {
    const messages = exportMessages([
      { kind: 'user', text: 'Förklara fotosyntes', attachments: [{ name: 'bild.png' }] },
      { kind: 'assistant', status: 'done', text: '## Fotosyntes\n\nVäxter gör **socker**.\n\n## You\nnot a turn', providerName: 'Claude Code', model: 'sonnet' },
      { kind: 'assistant', status: 'streaming', text: 'half' },
      { kind: 'team', run: { goal: 'x' } },
    ], () => 'The team built x.');
    const md = chatToMarkdown('Förklara fotosyntes', messages, new Date('2026-11-24T12:00:00Z'));
    expect(md).toContain('# Förklara fotosyntes');
    expect(md).toContain('## Claude Code · sonnet');
    const back = parseImport(md, 'Förklara fotosyntes.md');
    expect(back.source).toBe('0rqestra');
    expect(back.chats[0].title).toBe('Förklara fotosyntes');
    expect(back.chats[0].messages.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant']);
    expect(back.chats[0].messages[1].text).toBe('## Fotosyntes\n\nVäxter gör **socker**.\n\n## You\nnot a turn');
    expect(back.chats[0].messages[0].text).toContain('_Attached: bild.png_');
    expect(exportFileName('Vad är 2/3 * x? <test>')).toBe('Vad är 2 3 x test.md');
    expect(exportFileName('')).toBe('Chat.md');
    expect(exportFileName('Build a small landing page for my bakery.')).toBe('Build a small landing page for my bakery.md');
    expect(exportFileName('...')).toBe('Chat.md');
  });
});

describe('Importing chats', () => {
  it("reads Claude's data export, newest first, with only the text parts", () => {
    const r = parseImport(claudeExport, 'conversations.json');
    expect(r.source).toBe('Claude');
    expect(r.chats).toHaveLength(1);
    expect(r.chats[0].messages).toEqual([{ role: 'user', text: 'Vad är fotosyntes?' }, { role: 'assistant', text: 'Växter gör **socker** av ljus.', label: 'Claude' }]);
  });

  it("follows the shown branch of a ChatGPT conversation, without system messages or pictures", () => {
    const r = parseImport(gptExport, 'conversations.json');
    expect(r.source).toBe('ChatGPT');
    expect(r.chats[0].title).toBe('Matteprov');
    expect(r.chats[0].messages.map((m) => m.text)).toEqual(['Hjälp mig med derivator', 'Derivatan av x² är 2x.', 'Och x³?']);
  });

  it('reads plain Markdown with You and Assistant headings', () => {
    const r = parseImport('# Plugg\n\n## You\nVad är 2+2?\n\n## Assistant\n4.\n', 'plugg.md');
    expect(r.chats[0].messages).toEqual([{ role: 'user', text: 'Vad är 2+2?' }, { role: 'assistant', text: '4.', label: 'Assistant' }]);
  });

  it('says plainly when a file holds no chat, and keeps within the limits', () => {
    expect(() => parseImport('just some notes', 'notes.txt')).toThrow(/No chats found/);
    expect(() => parseImport('{"a":1}', 'x.json')).toThrow(/No chats found/);
    expect(() => parseImport('{oops', 'x.json')).toThrow(/not valid JSON/);
    const many = JSON.stringify(Array.from({ length: MAX_IMPORT_CHATS + 5 }, (_, i) => ({ name: `c${i}`, chat_messages: [{ sender: 'human', text: 'hej' }] })));
    const r = parseImport(many, 'conversations.json');
    expect(r.chats).toHaveLength(MAX_IMPORT_CHATS);
    expect(r.skipped).toBe(5);
  });

  it('makes read-only replies that the next message continues from', () => {
    let n = 0;
    const chats = toAppChats(parseImport(claudeExport, 'conversations.json'), () => `id${n++}`, 1000);
    expect(chats[0]).toMatchObject({ title: 'Fotosyntes', messages: [{ kind: 'user', text: 'Vad är fotosyntes?' }, { kind: 'assistant', status: 'done', readOnly: true, providerName: 'Claude (imported)' }] });
    expect(chats[0].id).toMatch(/^c[A-Za-z0-9_-]+$/);
  });
});

describe('downloading a chat in the browser', () => {
  it('downloads the Markdown under the file name and lets the link go afterwards', async () => {
    const made = [];
    const link = { clicked: 0, removed: 0, click() { this.clicked += 1; }, remove() { this.removed += 1; } };
    const doc = { createElement: (tag) => { made.push(tag); return link; }, body: { appendChild: (el) => { el.added = true; } } };
    let blob = null;
    const revoked = [];
    const url = { createObjectURL: (b) => { blob = b; return 'blob:chat'; }, revokeObjectURL: (h) => revoked.push(h) };
    const later = [];
    downloadText(doc, url, 'Bakery page.md', '# Bakery page\n', (fn) => later.push(fn));
    expect(made).toEqual(['a']);
    expect(link).toMatchObject({ href: 'blob:chat', download: 'Bakery page.md', added: true, clicked: 1, removed: 1 });
    expect(blob.type).toBe('text/markdown;charset=utf-8');
    expect(await blob.text()).toBe('# Bakery page\n');
    expect(revoked).toEqual([]);
    later.forEach((fn) => fn());
    expect(revoked).toEqual(['blob:chat']);
  });
  it('downloads bytes with their type: a Word document from "Open in" in the web app', async () => {
    const link = { click() {}, remove() {} };
    const doc = { createElement: () => link, body: { appendChild: () => {} } };
    let blob = null;
    const url = { createObjectURL: (b) => { blob = b; return 'blob:docx'; }, revokeObjectURL: () => {} };
    downloadFile(doc, url, 'Remote work.docx', new Uint8Array([0x50, 0x4b, 3, 4]), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', () => {});
    expect(link.download).toBe('Remote work.docx');
    expect(blob.type).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0x50, 0x4b, 3, 4]);
  });
  it('offers in the web app only what works there: Word and Markdown download, Google Docs pastes', () => {
    const openAs = readFileSync(new URL('./OpenAs.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(openAs).toContain("const WEB_CHOICES = [\n  { format: 'word', label: 'Word', hint: 'download', download: true },\n  { format: 'google', label: 'Google Docs', hint: 'paste' },\n  { format: 'markdown', label: 'Markdown', hint: 'download', download: true },\n];");
    expect(openAs).toContain("const web = typeof window !== 'undefined' && Boolean(window.__ORQESTRA_WEB__) && typeof api.file === 'function';");
    expect(openAs).toContain('downloadFile(document, URL, f.name, f.data, TYPES[format]);');
    const ipc = readFileSync(new URL('../main/docs/docs-ipc.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(ipc).toContain('ipcMain.handle("docs:file", (event, raw: unknown, rawFormat: unknown) => {');
    const preload = readFileSync(new URL('../preload/preload.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(preload).toContain('file: (source: { projectId: string; document?: string; text?: string; title?: string }, format: string) => ipcRenderer.invoke("docs:file", docSource(source), String(format)),');
  });
});
