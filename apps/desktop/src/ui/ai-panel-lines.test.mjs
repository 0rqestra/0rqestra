import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BILLING_TEXT, aiTiles, methodBilling, sheetLine, useLabel } from './add-ai-ui.mjs';
import { CATALOG } from '../main/connections/catalog.ts';
import { billingOf } from '../main/connections/store.ts';

const source = readFileSync(new URL('./AddAI.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const method = (id) => CATALOG.flatMap((v) => v.methods).find((m) => m.id === id);

describe('the panel of an AI in AI accounts', () => {
  it('does not promise "no provider bill" for an endpoint that can be a server elsewhere', () => {
    // The Ollama preset is on this computer, so it is free; the open endpoint has no address yet, and the main process
    // counts any address off this computer as metered.
    expect(methodBilling(method('custom-ollama'))).toBe(BILLING_TEXT.local);
    expect(billingOf(method('custom-ollama'), method('custom-ollama').baseUrl)).toBe('local');
    expect(methodBilling(method('custom-openai'))).toBe('Free on this computer · a server elsewhere may bill per use');
    expect(billingOf(method('custom-openai'), 'https://llm.example.com/v1')).toBe('api');
    expect(billingOf(method('custom-openai'), 'http://127.0.0.1:1234/v1')).toBe('local');
    for (const m of CATALOG.flatMap((v) => v.methods).filter((x) => x.billing !== 'local')) expect(methodBilling(m)).toBe(BILLING_TEXT[m.billing]);
  });

  it('names the maker and product under the name once, not the name again', () => {
    const tiles = aiTiles(CATALOG, [], []);
    const line = (id) => sheetLine(tiles.find((t) => t.id === id));
    expect(line('custom')).toBe('Ollama, LM Studio, vLLM or any OpenAI-compatible server');
    expect(line('xai')).toBe('Grok');
    expect(line('deepseek')).toBe('');
    for (const tile of tiles) expect(sheetLine(tile).split(' · ')).not.toContain(tile.name);
    expect(source).toContain('<div><h2>{tile.name}</h2>{sheetLine(tile) && <small>{sheetLine(tile)}</small>}</div>');
    expect(source).not.toContain('<small>{tile.by} · {tile.product}</small>');
  });

  it('asks to connect a server, not a key, when no way needs a key', () => {
    expect(CATALOG.find((v) => v.id === 'custom').methods.every((m) => !m.keyRequired)).toBe(true);
    expect(CATALOG.find((v) => v.id === 'xai').methods.some((m) => m.keyRequired)).toBe(true);
    expect(source).toContain("methods.some((m) => m.keyRequired) ? 'Connect with a key' : 'Connect a server'");
    expect(source).toContain('<small>{methodBilling(m)}</small>');
  });

  it('lists the Manager once in "Use for…", and an agent with its role', () => {
    expect(useLabel({ id: 'm', name: 'Manager', role: 'Manager' })).toBe('Manager');
    expect(useLabel({ id: 'm', name: 'Ada', role: 'Manager' })).toBe('Manager (Ada)');
    expect(useLabel({ id: 'a', name: 'Frontend', role: 'Frontend' })).toBe('Frontend');
    expect(useLabel({ id: 'a', name: 'Sam', role: 'Reviewer' })).toBe('Sam (Reviewer)');
    expect(source).toContain('<option key={n.id} value={n.id}>{useLabel(n)}</option>');
  });
});
