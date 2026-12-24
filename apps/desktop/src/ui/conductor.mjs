// The conductor in a new, empty chat (ChatAura.jsx): the Orqestra mark beside the greeting conducts with the mouse,
// and the ribbons of light behind the hero play along. The mark's arms follow the pointer; faster movement plays
// faster and louder (the ribbons drift quicker and swell); and each beat (a movement down that turns up, like a
// baton) flicks the arm and sends a swell through the ribbons. Only decoration: it reads where the pointer is and
// nothing else, keeps nothing and sends nothing anywhere.

export const BEAT_SPEED = 240; // px/s down, then up, for a turn to count as a beat
export const BEAT_GAP = 220; // ms between two beats at least
export const BEAT_LENGTH = 160; // ms a beat lasts (the flick and the swell)
export const REST_AFTER = 2400; // ms without movement before the conductor lowers its arms
const LATCH = 450; // ms a movement down is remembered while the pointer pauses at the bottom of a beat
export const AT_REST = Object.freeze({ head: 0, baton: 0, left: 0, lean: 0, tempo: 1, swell: 1 });

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, step = 10) => Math.round(v * step) / step || 0;

// Where the mark looks and how its arms move, from where the pointer is relative to the mark's centre. baton: the
// right arm in degrees, raised when the pointer is above or out to the right; left: the left arm, a softer echo; head:
// how far the ring leans toward the pointer (−12 to 12). A pointer far away gives the full gesture, one on the mark
// almost none.
export function aim(mark, pointer) {
  const dx = pointer.x - mark.x;
  const dy = pointer.y - mark.y;
  const dist = Math.hypot(dx, dy);
  if (!dist) return { head: 0, baton: 0, left: 0 };
  const reach = Math.min(1, dist / 420);
  const ux = dx / dist;
  const uy = dy / dist;
  return {
    head: round(clamp(ux * 12 * reach, -12, 12)),
    baton: round(clamp((-uy * 26 + ux * 8) * reach, -16, 30)),
    left: round(clamp((-uy * 12 - ux * 5) * reach, -10, 16)),
  };
}

// One pointer sample: the speed (smoothed over about 120 ms) and whether this sample is a beat.
export function track(prev, x, y, t) {
  if (!prev) return { x, y, t, speed: 0, falling: false, lastBeat: -Infinity, beat: false };
  const dt = Math.max(1, t - prev.t) / 1000;
  const vx = (x - prev.x) / dt;
  const vy = (y - prev.y) / dt;
  const speed = prev.speed + (Math.hypot(vx, vy) - prev.speed) * Math.min(1, dt * 8);
  const rising = vy < -BEAT_SPEED;
  const wasFalling = prev.falling && t - prev.t < LATCH;
  const beat = wasFalling && rising && t - prev.lastBeat >= BEAT_GAP;
  return { x, y, t, speed, falling: vy > BEAT_SPEED || (wasFalling && !rising), lastBeat: beat ? t : prev.lastBeat, beat };
}

// Between samples the music calms down: the speed fades within about a second of the pointer stopping.
export function settled(state, t) {
  if (!state) return 0;
  return state.speed * Math.exp(-Math.max(0, t - state.t) / 350);
}

// How fast the ribbons drift (1 is their own pace) and how much they swell, from the pointer's speed in px/s.
export function tempo(speed) {
  return round(1 + Math.min(1.6, Math.max(0, speed) / 650));
}
export function swell(speed) {
  return round(1 + Math.min(0.35, Math.max(0, speed) / 2000), 1000);
}

// Where everything wants to be at time t: arms and head toward the pointer while it moves, down after REST_AFTER; a
// beat flicks the baton and swells the ribbons for BEAT_LENGTH; lean moves the ribbons a little toward the pointer, in
// px. `band` is the vertical middle of the ribbons in the window.
export function target(state, mark, band, t) {
  if (!state || !mark || t - state.t > REST_AFTER) return { ...AT_REST, tempo: tempo(settled(state, t)) };
  const speed = settled(state, t);
  const beat = t - state.lastBeat < BEAT_LENGTH ? 1 : 0;
  const arms = aim(mark, state);
  return {
    ...arms,
    baton: arms.baton + beat * 12,
    lean: round(clamp((state.y - (band ?? state.y)) * 0.05, -14, 14)),
    tempo: tempo(speed),
    swell: round(swell(speed) + beat * 0.12, 1000),
  };
}

// One frame of easing toward the goal (most of the way in about 90 ms), so nothing jumps. Tempo is not eased here: the
// ribbons' own animations change speed without a jump.
export function ease(now, goal, dt) {
  const k = 1 - Math.exp(-Math.max(0, dt) / 90);
  const next = { tempo: goal.tempo };
  for (const key of ['head', 'baton', 'left', 'lean', 'swell']) next[key] = now[key] + (goal[key] - now[key]) * k;
  return next;
}

// Whether the conductor has come to rest, so the animation frames can stop until the pointer moves again.
export function atRest(now, goal) {
  if (goal.tempo !== 1 || goal.swell !== 1 || Math.abs(now.swell - 1) >= 0.001) return false;
  return ['head', 'baton', 'left', 'lean'].every((k) => goal[k] === 0 && Math.abs(now[k]) < 0.05);
}
