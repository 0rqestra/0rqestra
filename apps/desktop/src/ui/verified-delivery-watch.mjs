// One look at the hosted apps of the open project (verified-delivery.mjs decides what it means): a failed version is claimed and
// sent to the Manager, a passed one starts the count of attempts again, and a new app is deployed once its files are synced.
// Everything it does goes through the same calls a person's buttons make; it gives the Manager nothing but a message.
import { chainOf, runCostMicros } from './live-chat.mjs';
import { startsByItself } from './hosting-ui.mjs';
import { deletedFile, deliveryStage, failureOf, repairMessage, repairPlan, repairable } from './verified-delivery.mjs';

export const newMemory = () => ({ plans: new Map(), reset: new Set(), started: new Set(), lost: new Map() });

// Whether the project's last run used anything charged per use. A repair never starts paid work by itself, and no run to go by counts as paid.
export function lastRunCost(messages) {
  const run = [...(messages ?? [])].reverse().find((m) => m.kind === 'team' && m.run)?.run;
  if (!run) return true;
  return runCostMicros(run) > 0 || chainOf(run).spentMicros > 0;
}

const quietly = async (call, fallback = null) => {
  try {
    return await call();
  } catch {
    return fallback;
  }
};

// The file the server lacked, when the project's history can give it back: { path, sha }, else null. Looked up once.
async function lost(app, ctx, failure) {
  if (failure.kind !== 'missing_file' || !failure.file || !app.shared || !ctx.files) return null;
  const key = `${app.id}:${failure.attempt}`;
  if (!ctx.memory.lost.has(key)) {
    const found = await quietly(() => deletedFile(() => ctx.files.history(app.shared.sharedProjectId), app.root, failure.file), undefined);
    if (found === undefined) return null;
    ctx.memory.lost.set(key, found);
  }
  return ctx.memory.lost.get(key);
}

// Claims a failure and, when it is to be repaired, puts the lost file back or sends it to the Manager. The plan it settled on, or
// null to look again later.
async function send(app, ctx, view, failure, back) {
  if (!repairable(failure)) return { act: 'stop', why: 'machine' };
  const claim = await quietly(() => ctx.api.repairClaim(app.id, app.shared, failure.attempt, failure.revision, failure.signature), undefined);
  if (claim === undefined) return null;
  const plan = repairPlan(failure, claim, ctx.maxRepairs);
  if (plan.act === 'repair' && back) {
    // No AI for what the project already had. It goes back like any change, so a teammate's newer work is not overwritten.
    const done = await quietly(async () => { await ctx.files.restore(app.shared.sharedProjectId, back.path, back.sha); return true; }, false);
    return done ? { act: 'restored', file: back.path } : { act: 'ask', why: 'restore' };
  }
  if (plan.act === 'repair') {
    ctx.send(repairMessage({ name: app.name, failure, log: view.log, attempt: plan.attempt, max: plan.of, sameAsBefore: plan.sameAsBefore }));
    ctx.canSend = false;
  }
  return plan;
}

// Where the plan for a failure is kept. A version a person chose to run again (byHand, told anew each time it is put back) is kept
// apart from the repair that was sent when it first failed: nothing has been sent about this time.
const planKey = (app, failure) => `${app.id}:${failure.attempt}${failure.byHand ? `:${failure.at}` : ''}`;

async function decide(app, ctx, view, failure) {
  const key = planKey(app, failure);
  const settled = ctx.memory.plans.get(key);
  // Asked, and it did not finish: said so, and only the person sends it again.
  if (settled?.act === 'repair' && ctx.stalled) return { act: 'ask', why: 'stalled' };
  if (settled) return settled;
  // Only the computer of whoever asked for the deploy repairs it, so teammates' subscriptions are not used for it.
  if (view.pending?.mine !== true) return { act: 'wait', why: 'other' };
  if (!ctx.canEdit) return { act: 'wait', why: 'viewer' };
  if (!ctx.autoRepair) return { act: 'ask', why: 'off' };
  if (failure.byHand) return { act: 'ask', why: 'by_hand' };
  // Putting a file back costs nothing and needs no Manager.
  const back = await lost(app, ctx, failure);
  if (!back && ctx.paid) return { act: 'ask', why: 'paid' };
  if (!back && !ctx.canSend) return { act: 'wait', why: 'busy' };
  const plan = await send(app, ctx, view, failure, back);
  if (plan) ctx.memory.plans.set(key, plan);
  return plan ?? { act: 'wait', why: 'unreachable' };
}

export async function watchOnce(apps, ctx) {
  const seen = {};
  for (const app of apps) {
    const view = await quietly(() => ctx.api.view(app.id));
    if (!view) continue;
    if (ctx.startsItself && !ctx.memory.started.has(app.id) && view.state === 'not_deployed') {
      const live = await quietly(() => ctx.live.view(app.shared.sharedProjectId, false));
      if (startsByItself(view, live, { wanted: true, canEdit: ctx.canEdit, shared: app.shared })) {
        ctx.memory.started.add(app.id);
        await quietly(() => ctx.api.request(app.id, 'deploy', app.root ? { root: app.root } : null, app.shared, app.name));
      }
    }
    const checked = view.verification;
    if (ctx.canEdit && view.state === 'running' && checked?.state === 'passed' && checked.attempt === view.version && !ctx.memory.reset.has(`${app.id}:${checked.attempt}`)) {
      ctx.memory.reset.add(`${app.id}:${checked.attempt}`);
      await quietly(() => ctx.api.repairReset(app.id, app.shared));
    }
    const failure = failureOf(view);
    const plan = failure ? await decide(app, ctx, view, failure) : null;
    // What this computer has read of the workspace, to tell whether what was checked is what the files are now.
    const files = app.shared && ctx.live ? await quietly(() => ctx.live.view(app.shared.sharedProjectId, false)) : null;
    seen[app.id] = { view, files, plan, stage: deliveryStage(view, { repairing: plan?.act === 'repair' || plan?.act === 'restored' }) };
  }
  return seen;
}

// The person asks for the repair that did not start by itself (repair off, or runs that cost money).
export async function repairNow(app, ctx) {
  const view = await quietly(() => ctx.api.view(app.id));
  const failure = view && failureOf(view);
  if (!failure || !ctx.canSend || !ctx.canEdit) return null;
  const plan = await send(app, ctx, view, failure, await lost(app, ctx, failure));
  if (plan) ctx.memory.plans.set(planKey(app, failure), plan);
  return plan;
}
