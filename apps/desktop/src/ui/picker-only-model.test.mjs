import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pickerGroups } from './live-chat.mjs';

const chat = readFileSync(new URL('./LiveChat.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const model = (id, label) => ({ id, label, efforts: [] });

describe('Who answers: an AI with one model', () => {
  it('a server is a row of its own (the whole AI), a company inside Orqestra AI is not', () => {
    const groups = pickerGroups([
      { provider: 'conn_0123456789abcdef', name: 'My server', billing: 'local', models: [model('fake-model', 'Fake Model')] },
      { provider: 'conn_orqestraai', name: 'Orqestra AI', billing: 'orqestra', models: [model('deepseek-chat', 'DeepSeek V3'), model('claude-sonnet-4-6', 'Claude Sonnet 4.6')] },
    ]);
    const server = groups.find((g) => g.provider === 'conn_0123456789abcdef');
    expect(server.key).toBe(server.provider);
    expect(server.models).toHaveLength(1);
    const deepseek = groups.find((g) => g.family === 'deepseek');
    expect(deepseek.models).toHaveLength(1);
    expect(deepseek.key).not.toBe(deepseek.provider);
  });

  it('Auto says it uses the only model, and the only model of a whole AI has no switch while it is on', () => {
    expect(chat).toContain("const onlyModel = realModels.length === 1 ? realModels[0] : null;");
    expect(chat).toContain('const wholeAI = Boolean(inGroup) && inGroup.key === inGroup.provider;');
    expect(chat).toContain('{onlyModel ? `Uses ${short(inGroup, onlyModel)}, its only model` : `The best ${inGroup.name} model for each message`}');
    expect(chat).toContain("m.id !== 'auto' && !(wholeAI && m === onlyModel && !off);");
  });
});
