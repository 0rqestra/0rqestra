// What a screen reader hears while a reply is written and when it ends. A live region reads its text again whenever it
// changes, so the clock beside "Thinking" must stay outside it (it changes every second), and the end of a reply is said
// once, from a region that was there before the words arrived.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { replyEndedText } from './reply-facts.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('a screen reader and a reply being written', () => {
  it('hears "Reply ready" or "Reply stopped" when a reply ends, and nothing more for one that failed (it has its own alert)', () => {
    expect(replyEndedText('done')).toBe('Reply ready.');
    expect(replyEndedText('stopped')).toBe('Reply stopped.');
    expect(replyEndedText('failed')).toBe('');
    expect(replyEndedText('streaming')).toBe('');
  });

  it('hears what the model does, not the clock: only the activity is live in the line under the reply', () => {
    const facts = read('./ReplyFacts.jsx');
    const status = facts.slice(facts.indexOf('export function LiveStatus'), facts.indexOf('export function WhoLabel'));
    expect(status).toContain('<span className="live-status">');
    expect(status).not.toContain('aria-live');
    expect(status).toContain('<span className="live-status-activity" role="status">{activity}</span>');
    // The two live regions are the activity and the words said when the reply ends; the time is in neither.
    expect(status.match(/role="status"/g)).toHaveLength(2);
    expect(status).toContain('<span className="live-status-time">{elapsed(Math.max(0, now - since))}</span>');
    expect(status.indexOf('live-status-time')).toBeGreaterThan(status.indexOf('{activity}</span>'));
  });

  it('says the end from a region that is there from the start of the reply, and stays the same element when it ends', () => {
    const facts = read('./ReplyFacts.jsx');
    const status = facts.slice(facts.indexOf('export function LiveStatus'), facts.indexOf('export function WhoLabel'));
    expect(status).toContain('if (was.current === \'streaming\' && !streaming) setEnded(replyEndedText(state));');
    expect(status).toContain('const said = <span className="live-status-said" role="status" style={SPOKEN}>{ended}</span>;');
    // Two children in both cases, the line (or null in its place) and then the region, so React keeps the region.
    expect(status).toContain('if (!streaming || !status) return <>{null}{said}</>;');
    expect(status).toContain('return <><span className="live-status">');
    expect(status).toContain('</span>{said}</>;');
    // The chat draws it for every reply, not only while one is written, and the clock only ticks while it is.
    const chat = read('./LiveChat.jsx');
    expect(chat).toContain('<LiveStatus state={m.status} status={m.status === \'streaming\' ? liveStatus(m, ');
    expect(chat).not.toContain("m.status === 'streaming' && <LiveStatus");
    expect(status).toContain('const now = useNow(streaming);');
  });

  it('hears a team run say "Working" or "Paused", not its clock', () => {
    const activity = read('./Activity.jsx');
    const working = activity.slice(activity.indexOf('export function Working'), activity.indexOf('export function ActivityLog'));
    expect(working).toContain('<span className={`working-line ${done ? \'is-done\' : \'\'} ${className}`}>');
    expect(working).toContain('<span className="working-label" role="status">{label}</span>');
    expect(working.match(/role="status"/g)).toHaveLength(1);
  });
});
