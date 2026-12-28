import fs from "node:fs";
import { writeStored } from "../stored-json";
import { isConnectionId, isProviderId, PROVIDER_IDS, TOOL_DISPLAY, type ToolId, type ChatEvent, type ChatHandle, type ChatRequest, type ProviderAdapter, type ProviderId, type ProviderStatus, type RateLimit } from "./types";

// The last usage windows each tool reported in a reply. Claude Code reports them only while it
// answers, so the window shows the latest values with their time; Codex can also be asked directly.

// How long a connection (an API key or the person's own server) waits after a limit that named no end: a minute. Its
// 429 is mostly a rate limit of seconds, and a block with no end would stop it for good, since a blocked connection is
// never asked and connections report no usage windows that could lift it.
export const CONNECTION_WAIT_S = 60;

// How long a subscription tool waits after a limit that named no end: an hour. Claude Code, Copilot and Kimi report no
// usage windows in their status check, and a blocked tool is never asked, so a block with no end would stay for good,
// also after a restart. A try that is too early costs nothing: the provider refuses it and a new hour starts.
export const UNKNOWN_WAIT_MS = 3_600_000;

// Claude Code names a model's own limit by its family ("opus"); a request can name the model in full ("claude-opus-5-5").
export const modelFamily = (model: string): string => /^claude-(opus|sonnet|haiku|fable)\b/.exec(model)?.[1] ?? model;

export class LimitsStore {
  private metered = false;
  get allowMetered() { return this.metered; }
  setMetered(value: boolean) {
    this.metered = value;
    this.flush();
  }

  // Explicit failures and measured usage windows are independent evidence. A narrow
  // window must never disable a sibling model, even if they share a subscription.
  private routes = new Map<string, number | null>();
  // When a limit that named no end was first reported (milliseconds), by the same key.
  private since = new Map<string, number>();

  private open(key: string, nowMs: number): boolean {
    const reset = this.routes.get(key);
    if (reset === undefined) return false;
    return reset ? reset * 1000 > nowMs : nowMs - (this.since.get(key) ?? nowMs) < UNKNOWN_WAIT_MS;
  }

  limit(tool: ToolId, model?: string | null, nowMs = this.now()) {
    const resets: (number | null)[] = [];
    for (const key of model ? new Set([tool, tool + "/" + model, tool + "/" + modelFamily(model)]) : [tool]) {
      if (this.open(key, nowMs)) resets.push(this.routes.get(key) || null);
    }
    if (isProviderId(tool)) {
      const seen = this.latest.get(tool);
      for (const window of seen?.limits ?? []) {
        if (window.model && window.model !== model && window.model !== (model && modelFamily(model))) continue;
        if (window.usedPercent >= 100 && (window.resetsAt ? window.resetsAt * 1000 > nowMs : nowMs - seen!.at < UNKNOWN_WAIT_MS))
          resets.push(window.resetsAt ?? null);
      }
    }
    if (!resets.length) return null;
    return { reset: resets.includes(null) ? null : Math.max(...resets as number[]) };
  }

  private latest = new Map<ProviderId, { limits: RateLimit[]; at: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  private file: string | null = null;

  // Keeps the last values on disk, so Claude's percentages are still there after a restart (Claude Code
  // reports them only during a reply). A missing or damaged file just means there is nothing yet.
  persistTo(file: string): void {
    this.file = file;
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, { limits?: unknown; at?: unknown }>;
      const prefs = saved as unknown as { __metered?: boolean; __routes?: Record<string, number | null>; __since?: Record<string, number> };
      this.metered = prefs.__metered === true;
      this.routes = new Map(Object.entries(prefs.__routes ?? {}));
      // A block saved by an older version has no start time: its hour starts now.
      for (const [key, until] of this.routes) if (until == null) this.since.set(key, prefs.__since?.[key] ?? this.now());
      // Older versions kept a connection's limit with no end, which blocked it for good: such a block is dropped.
      for (const [key, until] of this.routes) if (until == null && isConnectionId(key.split("/")[0])) this.routes.delete(key);
      const blocks = (saved as unknown as { __blocked?: Record<string, unknown> }).__blocked;
      for (const id of PROVIDER_IDS) {
        const until = blocks?.[id];
        if (typeof until === "number" && Number.isFinite(until) && until > this.now()) this.routes.set(id, until / 1000);
        const v = saved[id];
        if (v && Array.isArray(v.limits) && typeof v.at === "number" && !this.latest.has(id)) {
          const limits = (v.limits as RateLimit[]).filter((l) => l && typeof l.label === "string" && typeof l.usedPercent === "number" && Number.isFinite(l.usedPercent));
          if (limits.length) this.latest.set(id, { limits, at: v.at });
        }
      }
    } catch {
      /* nothing saved yet */
    }
  }

  record(provider: ProviderId, limits: RateLimit[]): void {
    if (!limits.length) {
      // A completed subscription request confirms access even without percentages.
      if (this.routes.delete(provider)) this.flush();
      return;
    }
    for (const l of limits) {
      this.routes.delete(l.model ? provider + "/" + l.model : provider);
    }
    const seen = this.latest.get(provider);
    // A reply can report only the window that limits right now: keep the other window's last value. Not a full one that
    // named no end and whose hour is over: with this reply's time it would block the tool for another hour.
    const old = (seen?.limits ?? []).filter((o) => !(o.usedPercent >= 100 && !o.resetsAt && this.now() - seen!.at >= UNKNOWN_WAIT_MS));
    const merged = [...old.filter((o) => !limits.some((l) => l.label === o.label && l.model === o.model)), ...limits];
    this.latest.set(provider, { limits: merged, at: this.now() });
    this.flush();
  }

  exhausted(provider: ToolId, resetsAt?: number | null, model?: string): void {
    const key = model ? provider + "/" + model : provider;
    const until = resetsAt && resetsAt * 1000 > this.now() ? resetsAt : isConnectionId(provider) ? Math.ceil(this.now() / 1000) + CONNECTION_WAIT_S : null;
    if (until === null) {
      // The chat passes this store's own refusal back here (a model's limit under the full name that was asked for): that
      // is not news, so it does not start a new hour.
      if (this.limit(provider, model)) return;
      this.since.set(key, this.now());
    }
    this.routes.set(key, until);
    this.flush();
  }

  // A connection answered: whatever limit it had is over.
  confirm(tool: ToolId): void {
    const keys = [...this.routes.keys()].filter((key) => key === tool || key.startsWith(tool + "/"));
    for (const key of keys) this.routes.delete(key);
    if (keys.length) this.flush();
  }

  private flush(): void {
    if (this.file) {
      try { writeStored(this.file, JSON.stringify({ ...Object.fromEntries(this.latest), __metered: this.metered, __routes: Object.fromEntries(this.routes), __since: Object.fromEntries(this.since) })); }
      catch { /* Inställningen finns kvar i denna session. */ }
    }
  }

  // How much of its tightest open window each tool has left, in percent (windows that already started
  // over do not count). A tool that never reported limits is missing: unknown, not empty.
  left(nowMs: number = this.now()): Partial<Record<ProviderId, number>> {
    const out: Partial<Record<ProviderId, number>> = {};
    for (const [id, { limits, at }] of this.latest) {
      const open = limits.filter((l) => !l.model && !(l.usedPercent >= 100 && !l.resetsAt && nowMs - at >= UNKNOWN_WAIT_MS) && !(typeof l.resetsAt === "number" && l.resetsAt > 0 && l.resetsAt * 1000 <= nowMs));
      if (open.length) out[id] = Math.max(0, Math.min(100, Math.round(Math.min(...open.map((l) => 100 - l.usedPercent)))));
    }
    return { ...out, ...this.blockedLeft(nowMs) };
  }

  blockedLeft(nowMs: number = this.now()): Partial<Record<ProviderId, number>> {
    return Object.fromEntries(PROVIDER_IDS.filter(id => this.limit(id, null, nowMs)).map(id => [id, 0]));
  }

  get(provider: ProviderId): { limits: RateLimit[]; at: number } | null {
    return this.latest.get(provider) ?? null;
  }

  // Statuses with the newest limits: what the tool reported in its status check when it has some,
  // otherwise the last ones seen in a reply, with their time.
  merge(statuses: ProviderStatus[]): ProviderStatus[] {
    return statuses.map((original) => {
      const limit = this.limit(original.provider);
      const disabled = original.billing === "api" && !this.allowMetered;
      const status = { ...original, models: original.models.map(m => ({ ...m, exhausted: this.limit(original.provider, m.id) })),
        exhausted: limit, meteredDisabled: disabled,
        ...(limit || disabled ? { problem: disabled ? "Metered API disabled" : "Out of usage" } : {}) };
      // Connections (Add AI) report no usage windows; only the subscription tools have them.
      const seen = isProviderId(status.provider) ? this.latest.get(status.provider) : undefined;
      if (status.limits.length || !seen) return { ...status, limitsAt: null };
      return { ...status, limits: seen.limits, limitsAt: seen.at };
    });
  }
}

// The one store the whole app reads: chat Auto, the Planner and team runs balance the subscriptions with it.
export const sharedLimits = new LimitsStore();

// Short text for a prompt: "Claude 15% left, ChatGPT (Codex) 80% left". Null when nothing is known.
export function usageLeftText(left: Partial<Record<ProviderId, number>>): string | null {
  const names = TOOL_DISPLAY;
  const parts = (Object.keys(left) as ProviderId[]).map((id) => `${names[id]} ${left[id]}% left`);
  return parts.length ? parts.join(", ") : null;
}

// Makes an adapter tell the store about the limits in each completed reply (chat, planning and team runs).
export function recordLimits<T extends ProviderAdapter>(adapter: T, store: LimitsStore, metered = () => false): T {
  const chat = adapter.chat.bind(adapter);
  adapter.chat = (request: ChatRequest): ChatHandle => {
    const limit = store.limit(adapter.id, request.model);
    if (limit || (metered() && !store.allowMetered)) {
      async function* denied(): AsyncGenerator<ChatEvent> {
        yield { type: "failed", reason: limit ? "usage_limit" : "not_subscription", text: "",
          message: limit ? "Out of usage" : "Allow metered API usage in AI accounts first.",
          ...(limit ? { resetsAt: limit.reset, ...(request.model && !store.limit(adapter.id) ? {limitModel: request.model} : {}) } : {}) };
      }
      return { events: denied(), stop() {} };
    }
    const handle = chat(request);
    async function* events(): AsyncGenerator<ChatEvent> {
      for await (const event of handle.events) {
        if (event.type === "completed") { if (isProviderId(adapter.id)) store.record(adapter.id, event.limits); else store.confirm(adapter.id); }
        if (event.type === "failed" && event.reason === "usage_limit") store.exhausted(adapter.id, event.resetsAt, event.limitModel);
        yield event;
      }
    }
    return { events: events(), stop: () => handle.stop() };
  };
  return adapter;
}
