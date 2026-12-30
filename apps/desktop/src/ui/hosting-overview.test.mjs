import { describe, expect, it } from 'vitest';
import { capacityNote, capacityRows, isCapacityRefusal, overviewControls, overviewStatus, projectLabel, sortProjects } from './hosting-overview.mjs';

const row = (state, more = {}) => ({ project: 'abcdef123456', state, asleep: false, version: null, versions: [], canControl: true, pending: null, ...more });
const cap = (containers = {}, sites = {}) => ({ updatedAt: null, containers: { used: 1, max: 5, mine: 1, perUser: 3, ...containers }, sites: { used: 0, max: 20, mine: 0, perUser: 10, ...sites } });

describe('overviewStatus', () => {
  it('names every state, with a sleeping app as Paused', () => {
    const label = (s, more) => overviewStatus(row(s, more)).label;
    expect(['running', 'building', 'starting', 'stopped', 'failed', 'not_deployed', 'queued', 'updating'].map((s) => label(s))).toEqual(['Running', 'Building', 'Starting', 'Stopped', 'Failed', 'Not deployed', 'Queued', 'Updating']);
    expect(label('running', { asleep: true })).toBe('Paused');
    expect(label('stopped', { asleep: true })).toBe('Stopped');
    expect(label('nonsense')).toBe('Not deployed');
    expect(label('not_deployed', { pending: { action: 'deploy', status: 'queued' } })).toBe('Queued');
  });
});

describe('overviewControls', () => {
  it('starts a stopped or failed project that has a version', () => {
    expect(overviewControls(row('stopped', { versions: [1] }))).toEqual({ start: true, stop: false });
    expect(overviewControls(row('failed', { version: 2 }))).toEqual({ start: true, stop: false });
    expect(overviewControls(row('stopped'))).toEqual({ start: false, stop: false });
  });
  it('stops a running or paused project', () => {
    expect(overviewControls(row('running', { versions: [1] }))).toEqual({ start: false, stop: true });
    expect(overviewControls(row('running', { asleep: true }))).toEqual({ start: false, stop: true });
  });
  it('offers nothing to someone who may not control it, or while something is going on', () => {
    expect(overviewControls(row('running', { canControl: false }))).toEqual({ start: false, stop: false });
    expect(overviewControls(row('stopped', { versions: [1], pending: { action: 'start', status: 'queued' } }))).toEqual({ start: false, stop: false });
    expect(overviewControls(row('building'))).toEqual({ start: false, stop: false });
  });
});

describe('projectLabel', () => {
  const locals = [{ id: 'abcdef123456', name: 'Padel' }, { id: 'local2', name: 'Shared one', sharedProjectId: 's1' }];
  it('takes the name, then the local project, then the app folder, then a short id', () => {
    expect(projectLabel(row('running', { name: 'Spel 1' }), locals)).toBe('Spel 1');
    expect(projectLabel(row('running'), locals)).toBe('Padel');
    expect(projectLabel(row('running', { project: 's1-0123456789abcdef', shared: { sharedProjectId: 's1', key: '0123456789abcdef' } }), locals)).toBe('Shared one');
    expect(projectLabel(row('running', { app: 'apps/game' }), [])).toBe('apps/game');
    expect(projectLabel(row('running'), [])).toBe('abcdef12');
  });
});

describe('sortProjects', () => {
  it('puts what runs first, then by name', () => {
    const list = [row('stopped', { name: 'a' }), row('running', { name: 'c' }), row('running', { name: 'b' })];
    expect(sortProjects(list, []).map((p) => p.name)).toEqual(['b', 'c', 'a']);
  });
});

describe('capacity', () => {
  it('says what is used in all and by the person', () => {
    const [apps, sites] = capacityRows(cap());
    expect(apps).toMatchObject({ label: 'Server apps', total: '1 of 5 in use', yours: '1 of 3 yours', limit: null });
    expect(sites).toMatchObject({ label: 'Static sites', total: '0 of 20 in use', yours: '0 of 10 yours' });
  });
  it('explains a reached limit', () => {
    expect(capacityRows(cap({ used: 5 }))[0].limit).toMatch(/server is full/i);
    expect(capacityRows(cap({ mine: 3 }))[0].limit).toMatch(/your limit of 3 server apps/i);
    expect(capacityRows(cap({}, { mine: 10 }))[1].limit).toMatch(/your limit of 10 static sites/i);
  });
  it('is null when the server has not said', () => {
    expect(capacityRows(null)).toBeNull();
  });
  it('knows a capacity refusal from a size limit', () => {
    expect(isCapacityRefusal('Only 3 projects can run at once. Stop one first.')).toBe(true);
    expect(isCapacityRefusal('The server is full.')).toBe(true);
    expect(isCapacityRefusal('You have reached your limit of 3 apps.')).toBe(true);
    expect(isCapacityRefusal('The project is over its 500 MB limit.')).toBe(false);
    expect(isCapacityRefusal('It crashed.')).toBe(false);
  });
  it('says there is room again', () => {
    expect(capacityNote('The server is full.', cap())).toBe('There is room now. Try again.');
    expect(capacityNote('The server is full.', cap({ used: 5 }))).toBeNull();
    expect(capacityNote('Your static site limit is reached.', cap({ used: 5 }))).toBe('There is room now. Try again.');
    expect(capacityNote('The server is full.', null)).toBeNull();
    expect(capacityNote('It crashed.', cap())).toBeNull();
  });
});
