// The conductor above a new, empty chat's greeting (ConductorFigure.jsx): a small figure at a music stand. Its eyes
// and baton follow the mouse, a stroke of the mouse down and up is a beat, the baton goes up when the message box is
// chosen, and while the person types it looks down at its score, strikes up when typing starts and keeps time with
// the keys. Pure functions, so the motion is tested without a browser. Only decoration: it reads where the pointer is
// and how long the message is, keeps nothing and sends nothing anywhere.

export const BEAT_SPEED = 240; // px/s down, then up, for a mouse stroke to count as a beat
export const BEAT_GAP = 320; // ms between two beats at least: about 190 a minute, however fast someone types
export const BEAT_LENGTH = 300; // ms a beat lasts: the baton dips quickly and comes back up
export const STRIKE_LENGTH = 620; // ms the strike-up lasts: the baton lifts, strikes down and settles
export const STRIKE_AFTER = 1500; // ms without typing before the next key starts with a strike-up again
export const TYPING_HOLD = 1200; // ms after the last key that the conductor still reads its score
export const REST_AFTER = 2400; // ms without mouse movement before the eyes come back to the middle
export const EYE_X = 3.6; // how far the eyes move inside the head, in the drawing's units
export const EYE_Y = 2.6;
export const READ_Y = 6; // how far the eyes go down to read the score: further than to follow the mouse
export const NOTES_FULL = 90; // characters that fill both lines of notes on the stand
export const STILL_AFTER = 30000; // ms without the mouse or a key before the figure stops breathing and blinking
const LATCH = 450; // ms a movement down is remembered while the pointer pauses at the bottom of a beat

// The pose, all 0 as drawn. eyeX/eyeY and headX/headY: offsets in the drawing's units (positive is right and down).
// baton and left: how far each arm turns at the shoulder in degrees, positive is down.
export const AT_REST = Object.freeze({ eyeX: 0, eyeY: 0, headX: 0, headY: 0, baton: 0, left: 0 });
const KEYS = Object.keys(AT_REST);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, step = 100) => Math.round(v * step) / step || 0;

// Nothing has happened yet.
export function fresh() {
  return { x: null, y: null, t: -Infinity, falling: false, lastBeat: -Infinity, beat: false, typedAt: -Infinity, strikeAt: -Infinity, length: 0, focused: false };
}

// Where the figure looks and how its arms move, from where the pointer is relative to its eyes. A pointer far away
// gives the whole gesture, one on the figure almost none. The baton rises toward a pointer above or out to the right.
export function aim(figure, pointer) {
  const dx = pointer.x - figure.x;
  const dy = pointer.y - figure.y;
  const dist = Math.hypot(dx, dy);
  if (!dist) return { ...AT_REST };
  const reach = Math.min(1, dist / 360);
  const ux = dx / dist;
  const uy = dy / dist;
  return {
    eyeX: round(ux * EYE_X * reach),
    eyeY: round(uy * EYE_Y * reach),
    headX: round(ux * 1.6 * reach),
    headY: round(uy * 1.2 * reach),
    baton: round(clamp((uy * 14 - ux * 4) * reach, -14, 14)),
    left: round(clamp((uy * 8 + ux * 3) * reach, -8, 8)),
  };
}

// One pointer sample, and whether it is a beat: a movement down that turns up faster than BEAT_SPEED.
export function track(prev, x, y, t) {
  const s = prev ?? fresh();
  if (s.x === null) return { ...s, x, y, t, falling: false, beat: false };
  const dt = Math.max(1, t - s.t) / 1000;
  const vy = (y - s.y) / dt;
  const rising = vy < -BEAT_SPEED;
  const wasFalling = s.falling && t - s.t < LATCH;
  const beat = wasFalling && rising && t - s.lastBeat >= BEAT_GAP && t - s.strikeAt >= STRIKE_LENGTH;
  return { ...s, x, y, t, falling: vy > BEAT_SPEED || (wasFalling && !rising), lastBeat: beat ? t : s.lastBeat, beat };
}

// A key in the message box (the input event), with the message's length after it. After a pause the conductor strikes
// up; while the keys keep coming it beats, but never faster than BEAT_GAP, so fast typing keeps a steady tempo.
export function typed(prev, t, length) {
  const s = prev ?? fresh();
  const chars = Math.max(0, Math.floor(Number(length) || 0));
  if (t - s.typedAt >= STRIKE_AFTER) return { ...s, typedAt: t, strikeAt: t, length: chars, beat: false };
  const beat = t - s.lastBeat >= BEAT_GAP && t - s.strikeAt >= STRIKE_LENGTH;
  return { ...s, typedAt: t, length: chars, lastBeat: beat ? t : s.lastBeat, beat };
}

// The message box gained or lost focus: the conductor lifts its baton, ready, while it is chosen.
export function boxFocus(prev, focused) {
  return { ...(prev ?? fresh()), focused: Boolean(focused) };
}

// One beat, from 0 through 1 and back: the baton dips in 70 ms and comes back up over the rest of BEAT_LENGTH.
export function beatCurve(dt) {
  if (!(dt >= 0) || dt >= BEAT_LENGTH) return 0;
  const down = 70;
  return dt < down ? Math.sin((dt / down) * (Math.PI / 2)) : Math.cos(((dt - down) / (BEAT_LENGTH - down)) * (Math.PI / 2));
}

// The strike-up: the baton lifts (to −0.6) for 180 ms, strikes down past a beat (to 1.25) by 280 ms and settles.
export function strikeCurve(dt) {
  if (!(dt >= 0) || dt >= STRIKE_LENGTH) return 0;
  if (dt < 180) return -0.6 * Math.sin((dt / 180) * (Math.PI / 2));
  if (dt < 280) return -0.6 + 1.85 * Math.sin(((dt - 180) / 100) * (Math.PI / 2));
  return 1.25 * Math.cos(((dt - 280) / (STRIKE_LENGTH - 280)) * (Math.PI / 2));
}

// Where everything wants to be at time t. `figure` is where the eyes are on the screen.
export function target(state, figure, t) {
  if (!state || !figure) return { ...AT_REST };
  const pose = state.x !== null && t - state.t <= REST_AFTER ? aim(figure, state) : { ...AT_REST };
  if (state.focused) {
    pose.baton -= 8;
    pose.left -= 5;
  }
  // Reading the score: eyes and head down at the stand.
  if (t - state.typedAt < TYPING_HOLD) Object.assign(pose, { eyeX: 0, eyeY: READ_Y, headX: 0, headY: 3 });
  const beat = beatCurve(t - state.lastBeat);
  const strike = strikeCurve(t - state.strikeAt);
  pose.baton = round(pose.baton + beat * 16 + strike * 24);
  pose.left = round(pose.left + beat * 5 + strike * 9);
  pose.headY = round(pose.headY + beat * 0.8 + Math.max(0, strike));
  return pose;
}

// How soon the goal changes by itself (a beat or strike under way, reading or pointing that will end), in ms; Infinity
// when only a new event can change it. The figure stops drawing frames while nothing is due.
export function nextChange(state, t) {
  if (!state) return Infinity;
  if (t - state.lastBeat < BEAT_LENGTH || t - state.strikeAt < STRIKE_LENGTH) return 0;
  const ends = [state.typedAt + TYPING_HOLD, state.x === null ? -Infinity : state.t + REST_AFTER].filter((end) => end > t);
  return ends.length ? Math.ceil(Math.min(...ends) - t) : Infinity;
}

// One frame of easing toward the goal: the baton is quick (most of the way in about 45 ms), so beats stay crisp; the
// eyes and head are softer, so they glide.
const SOFTNESS = { eyeX: 110, eyeY: 110, headX: 160, headY: 120, baton: 45, left: 70 };
export function ease(now, goal, dt) {
  const next = {};
  for (const key of KEYS) next[key] = now[key] + (goal[key] - now[key]) * (1 - Math.exp(-Math.max(0, dt) / SOFTNESS[key]));
  return next;
}

// Whether the pose has reached its goal, so it can be set exactly and the frames can stop.
export function settled(now, goal) {
  return KEYS.every((key) => Math.abs(now[key] - goal[key]) < 0.02);
}

// How much of the notes on the stand are written, from 0 to 1: they fill as the message grows.
export function score(length) {
  return round(Math.min(1, Math.max(0, length) / NOTES_FULL));
}

// How long until the figure stops breathing and blinking (livechat.css), given when someone last moved the mouse or
// pressed a key: 0 means now. An open window that nobody uses then costs no CPU; the next movement wakes it.
export function stillIn(lastStir, now) {
  return Math.max(0, STILL_AFTER - (now - lastStir));
}
