import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { projectTree } from './project-tree.mjs';
import { vendorOf } from './reply-facts.mjs';

const CONN = 'conn_0123456789abcdef';
// A connection as main/connections/store.ts reports it: the model is whatever id the server gave.
const server = (model, vendor = 'custom') => ({ provider: CONN, name: 'My server', installed: true, subscription: true, billing: 'local', models: [{ id: model, label: model }], connection: { id: CONN, vendor, method: 'custom-openai', roles: ['chat'] } });
const reply = (model) => ({ id: 'r1', kind: 'assistant', status: 'done', startedAt: 5, calls: [{ provider: CONN, model }] });

describe('the tree with your own AI server', () => {
  it('shows the server as connected, and its replies, when the model has no maker it knows', () => {
    const tree = projectTree({ tools: [server('fake-model')], messages: [reply('fake-model')] });
    expect(tree.families.map((f) => f.id)).toEqual(['open']);
    const open = tree.families[0];
    expect(open.connected).toBe(true);
    expect(open.models).toEqual(['Fake Model']);
    expect(open.history.map((h) => h.task)).toEqual(['A reply']);
  });

  it('names a model by its maker, also when the server writes the maker first', () => {
    expect(vendorOf('meta-llama/Llama-4-Scout-17B', null)).toBe('meta');
    expect(vendorOf('meta-llama-3.1-8b-instruct', null)).toBe('meta');
    expect(vendorOf('Qwen/Qwen3-8B', null)).toBe('alibaba');
    expect(vendorOf('mistralai/Mistral-Small-3.2', null)).toBe('mistral');
    expect(vendorOf('deepseek-ai/DeepSeek-R1', null)).toBe('deepseek');
    expect(vendorOf('google/gemma-3-12b', null)).toBe('google');
    expect(vendorOf('openai/gpt-oss-20b', null)).toBe('openai');
    // Orqestra AI's own ids are left as they are: an open model on OpenRouter stays an open model.
    expect(vendorOf('openrouter-meta-llama/llama-3.3-70b:free', null)).toBe('open');
    expect(projectTree({ tools: [server('meta-llama/Llama-4-Scout-17B')] }).families.map((f) => f.id)).toEqual(['llama']);
    expect(projectTree({ tools: [server('qwen2.5-coder:7b')] }).families.map((f) => f.id)).toEqual(['qwen']);
  });

  it('puts a model it does not know on a company key under that company', () => {
    expect(projectTree({ tools: [server('my-tuned-model', 'xai')] }).families.map((f) => f.id)).toEqual(['grok']);
  });

  it('leaves the customer app and tools that are not connections as they were', () => {
    const customer = projectTree({ tools: [server('fake-model')], customer: true });
    expect(customer.families.some((f) => f.id === 'open' || f.connected)).toBe(false);
    const unknown = projectTree({ tools: [{ provider: 'conn_x', installed: true, subscription: true, models: [{ id: 'fake-model' }] }] });
    expect(unknown.families).toHaveLength(12);
    expect(unknown.families.every((f) => !f.connected)).toBe(true);
  });

  it('lets a longer family name take two lines in the narrow tree instead of an ellipsis', () => {
    const css = readFileSync(new URL('./tree.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(css).toContain('.is-compact .pt-fam .pt-name{font-size:12px;white-space:normal;line-height:1.2;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}');
    expect(css).toContain('.pt-fam{height:46px}');
  });
});
