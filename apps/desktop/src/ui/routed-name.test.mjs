import { describe, expect, it } from 'vitest';
import { applyChatEvent } from './live-chat.mjs';

// A reply that Orqestra starts again on the same AI (to complete a visual) keeps the AI's name under it. A connection
// has no fixed name, so it showed its id ("conn_b33cd7954bb815da") in place of "My server".
describe('a restarted reply keeps the name of its AI', () => {
  const reply = { kind: 'assistant', status: 'streaming', text: 'A first try', provider: 'conn_b33cd7954bb815da', providerName: 'My server', model: 'fake-model' };

  it('keeps a connection\'s name when the reply starts again on it', () => {
    const next = applyChatEvent(reply, { type: 'routed', provider: 'conn_b33cd7954bb815da', model: null, reason: 'Completing the requested inline visualization.', restart: true });
    expect(next).toMatchObject({ providerName: 'My server', text: '', status: 'streaming' });
  });

  it('names a tool by its own name, and falls back to the id only for an AI it has no name for', () => {
    expect(applyChatEvent(reply, { type: 'routed', provider: 'codex', model: 'gpt-6.2-mini' }).providerName).toBe('Codex');
    expect(applyChatEvent(reply, { type: 'routed', provider: 'conn_0123456789abcdef', model: null }).providerName).toBe('conn_0123456789abcdef');
  });
});
