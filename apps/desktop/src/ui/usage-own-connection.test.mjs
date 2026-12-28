import { describe, expect, it } from 'vitest';
import { usageView } from './sidebar-ui.mjs';

// Statuses as connections/store.ts statusOf makes them: an own connection is "subscription: true" with a connection.
const connection = (provider, name, vendor, billing) => ({ provider, name, installed: true, signedIn: true, subscription: true, billing, models: [{ id: 'm', label: 'M', efforts: [], isDefault: true }], connection: { id: provider, vendor, method: `${vendor}-x`, roles: [] } });

describe('Usage left for an AI connection of your own', () => {
  it('says why there is nothing to report, instead of a "Not reported yet" that never changes', () => {
    const rows = usageView([
      connection('conn_0123456789abcdef', 'My server', 'custom', 'local'),
      connection('conn_fedcba9876543210', 'OpenAI', 'openai', 'api'),
    ]);
    expect(rows.map((r) => [r.name, r.unknown])).toEqual([
      ['My server', 'Your own server: no plan limit'],
      ['OpenAI', 'Billed per use: no plan limit'],
    ]);
  });

  it('leaves the subscriptions and Orqestra AI as they were', () => {
    const rows = usageView([
      { provider: 'claude', name: 'Claude', installed: true, signedIn: true, subscription: true, models: [] },
      { provider: 'copilot', name: 'Copilot', installed: true, signedIn: true, subscription: true, models: [] },
      connection('conn_orqestraai', 'Orqestra AI', 'orqestra', 'api'),
    ]);
    expect(rows.map((r) => r.unknown)).toEqual(['Not known yet. Claude reports it when it answers.', 'Not reported yet', 'Not reported yet']);
  });
});
