import type { OAuthProvider, OAuthReturn, OAuthWiring, PendingOAuth } from "./oauth";
import { logTrafficEvery } from "./traffic-guard";
import { folderChoices } from "../folders/folders-ipc";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { app, clipboard, ipcMain, net, powerMonitor, safeStorage, shell, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { toolEnvironment } from "../providers/tool-env";
import type { Plan } from "../team/plan";
import type { TeamEvent } from "../team/runner";
import { ActivityMonitor } from "./activity";
import { FriendActivity } from "./friend-status";
import { BriefPublisher, fileOutbox } from "./briefs";
import { CatchUpLog, parseKept } from "./catch-up-log";
import { ReservationCoordinator, type Gate, type StartNotice } from "./reservations";
import { TaskRegistryClient } from "./task-registry";
import { SharedTaskCoordinator } from "./shared-tasks";
import { gitRunner } from "./git-checkout";
import { PresenceHub, type PresenceTarget, type SocketLike } from "./presence";
import { LinkStore, SessionStore } from "./local-store";
import { dropStaleLiveUrl, resolveLiveUrl } from "./live-config";
import { LiveSyncClient, type LiveSocket } from "./live-sync";
import { LiveWorkPublisher, LiveWorkStore, type ChatWorkEvent } from "./live-work";
import { WorkLogPublisher } from "./work-log";
import type { FetchLike } from "./supabase-api";
import { inviteLinkBase, writeInviteToClipboard } from "./invite-link";
import { loadTeamsConfig } from "./teams-config";
import { TeamsService } from "./teams-service";
import { gitSpawner } from "./shared-checkout";
import { reposFolder } from "../github/repos-folder";
import { GithubClient } from "../github/github";
import { JoinStore } from "./project-join";
import { BridgeLive, buildMessage, toPayload, wireId } from "./multiplayer/bridge-live";
import { SharedOrchestration } from "./multiplayer/shared-orchestration";
import { gitRunner as accessGitRunner } from "../access/git";
import { LiveService } from "../live/live-service";
import { AppliedState } from "../share/apply-incoming";
import { ApplyService } from "../share/apply-service";
import { IncomingPauseStore } from "../share/incoming-pause";
import { ShareService } from "../share/share-service";
import type { GithubShareContext } from "../share/github-transport";
import { AreaProposer, FileProposalCache, topFolders, type Ask } from "./area-proposal";

// Electron wiring for Teams. Every request is accepted only from the app's own window. The window
// never sends a folder path: folders are chosen in the app's folder menu (main lists them, the window sends an id), and the window
// refers to the result by an id. Tokens stay in this process; the session is encrypted with the
// operating system's key store (safeStorage) before it is written to disk.

const readFile = (file: string): string | null => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

export interface TeamsWiring {
  service: TeamsService;
  orchestration: SharedOrchestration;
  // The live view of shared projects (main/live).
  live: LiveService;
  // The Live Event Server's address, or null without one.
  liveUrl: string | null;
  // The Supabase project this app uses, or null when none is set up (or it was refused).
  backend: () => { url: string; publishableKey: string } | null;
  // Team run events from main/team, for work briefs (phase 3) and releasing reservations (phase 5).
  onRunEvent: (info: { runId: string; localProjectId: string; plan: Plan }, event: TeamEvent) => Promise<void>;
  // Before a team run starts: reserve its paths in a linked project (phase 5). While coordination is
  // unreachable the start waits; notify tells the run card (Live Sync phase 3).
  beforeStart: (info: { runId: string; localProjectId: string; plan: Plan }, notify?: (notice: StartNotice) => void) => Promise<Gate>;
  // Stop pressed while a start still waits for coordination.
  cancelStart: (runId: string) => void;
  // A chat reply's event in a local project: content-free status for teammates (live-work.ts onChatEvent).
  onChatEvent: (localProjectId: string, requestId: string, event: ChatWorkEvent) => void;
}

// The folders a local project already works in (Computer access), set once access is wired in main.ts.
let projectFolders: (localProjectId: string) => string[] = () => [];
export function setProjectFolders(fn: (localProjectId: string) => string[]): void {
  projectFolders = fn;
}
// The folder a local project already works in (copied into a new remote workspace), set in main.ts.
let seedFolder: (localProjectId: string) => string | null = () => null;
export function setSeedFolder(fn: (localProjectId: string) => string | null): void {
  seedFolder = fn;
}
// Sharing the person's own folder instead of a copy (desktop only; set in main.ts): the project's own folder, and what
// happens to the access given to the copy 0rqestra kept until now.
let userFolder: (localProjectId: string) => string | null = () => null;
export function setUserFolder(fn: (localProjectId: string) => string | null): void {
  userFolder = fn;
}
let releaseCopy: (localProjectId: string, copy: string) => void = () => undefined;
export function setCopyRelease(fn: (localProjectId: string, copy: string) => void): void {
  releaseCopy = fn;
}
// Share through GitHub: the linked repository, level and sign-in of a local project, set once the GitHub broker is wired (team-ipc.ts).
let githubShare: (localProjectId: string) => GithubShareContext | null = () => null;
export function setGithubShare(fn: (localProjectId: string) => GithubShareContext | null): void {
  githubShare = fn;
}
// Lets a project's agents work in its shared checkout (Computer access), set once access is wired.
let grantCheckout: (localProjectId: string, folder: string) => void = () => undefined;
export function setCheckoutGrant(fn: (localProjectId: string, folder: string) => void): void {
  grantCheckout = fn;
}

export interface OAuthLoopbackWiring {
  providers: OAuthProvider[];
  open: () => Promise<{ redirectTo: string; result: Promise<OAuthReturn>; close(): void }>;
  // Opens the sign-in page in the person's own browser (shell.openExternal).
  browse: (url: string) => Promise<void>;
}

// refuseHosts: Supabase projects this app must never use (the customer app refuses Orqestra Dev's).
export function registerTeamsIpc(isTrusted: (event: IpcMainInvokeEvent) => boolean, getWindow: () => BrowserWindow | null, opts: { askModel?: Ask; refuseHosts?: readonly string[]; flavor?: "dev" | "commercial"; tokensOnServer?: boolean; oauth?: OAuthWiring; oauthLoopback?: OAuthLoopbackWiring } = {}): TeamsWiring {
  // The desktop app's Google sign-in: the system browser, and the answer on a loopback address (oauth-loopback.ts).
  // The verifier stays in this process; each sign-in gets its own one-time server.
  let loopbackRedirect = "";
  let loopbackPending: PendingOAuth | null = null;
  let loopbackOpen: { close(): void } | null = null;
  const loopbackOAuth: OAuthWiring | null = opts.oauthLoopback ? {
    providers: opts.oauthLoopback.providers,
    redirectTo: () => loopbackRedirect,
    store: { save: (p) => { loopbackPending = p; }, take: () => { const p = loopbackPending; loopbackPending = null; return p; } },
  } : null;
  const oauthWiring = opts.oauth ?? loopbackOAuth;
  const dir = () => path.join(app.getPath("userData"), "teams");
  const config = () =>
    loadTeamsConfig({
      env: process.env,
      readFile,
      userFile: path.join(app.getPath("userData"), "teams-config.json"),
      bundledFile: path.join(app.getAppPath(), "teams-config.json"),
      refuseHosts: opts.refuseHosts ?? [],
    });
  const fetchImpl: FetchLike = async (url, init) => {
    const response = await net.fetch(url, { method: init.method, headers: init.headers, ...(init.body !== undefined ? { body: init.body } : {}), ...(init.signal ? { signal: init.signal } : {}) });
    return { ok: response.ok, status: response.status, text: () => response.text(), arrayBuffer: () => response.arrayBuffer() };
  };
  // Presence (phase 2): one Realtime connection for this app session, created when Teams is
  // configured and there is something to watch.
  let hub: PresenceHub | null = null;
  // Whether the Realtime connection is live: then changes arrive as broadcasts, and the safety-net polling
  // below can run less often.
  let realtimeLive = false;
  const sessionKey = crypto.randomUUID();
  const ensureHub = (): PresenceHub | null => {
    if (hub) return hub;
    const c = config();
    if (!c.ok) return null;
    const url = `${c.config.url.replace(/^http/, "ws")}/realtime/v1/websocket?apikey=${encodeURIComponent(c.config.publishableKey)}&vsn=1.0.0`;
    hub = new PresenceHub({
      url,
      sessionKey,
      createSocket: (u) => new WebSocket(u) as unknown as SocketLike,
      getToken: () => service.accessToken(),
      onChange: (snapshot) => {
        realtimeLive = Object.values(snapshot).some((p) => p.connection === "live");
        service.setPresence(snapshot);
        // Connected again: send any brief that is still waiting.
        if (Object.values(snapshot).some((p) => p.connection === "live")) {
          void publisher.flush();
          void workLog.flush();
        }
      },
      onBriefs: (projectId) => void service.refreshBriefs(projectId),
      onTeamChanged: () => void service.refresh(),
      onFriendsChanged: () => void service.refreshSocial(),
      onChat: (projectId) => void service.refreshChat(projectId),
      onChecklist: (projectId) => void service.refreshChecklist(projectId),
      onTree: (projectId) => void service.refreshTrees(projectId),
      onOrchestration: (projectId) => orchestration.invalidate(projectId),
      onWorkspace: (projectId) => service.workspaceChanged(projectId),
      onLive: (projectId) => service.liveChanged(projectId),
      onArtifacts: (projectId) => service.artifactsChanged(projectId),
      onFriends: (presence) => service.setFriendsPresence(presence),
    });
    hub.setActive(activity.isActive());
    hub.setFriendStatus(friendActivity.current());
    return hub;
  };
  // My status for friends: activity inside 0rqestra's window (reported by the window), or Away set by
  // hand, which is kept on this computer until going back to automatic.
  const awayFile = path.join(dir(), "friend-status.json");
  const savedAway = (() => {
    try {
      return (JSON.parse(fs.readFileSync(awayFile, "utf8")) as { manualAway?: unknown }).manualAway === true;
    } catch {
      return false;
    }
  })();
  const friendActivity = new FriendActivity({
    manualAway: savedAway,
    onChange: (status) => {
      hub?.setFriendStatus(status);
      service.setMyStatus(status);
    },
    onManual: (on) => {
      try {
        fs.mkdirSync(path.dirname(awayFile), { recursive: true });
        fs.writeFileSync(awayFile, JSON.stringify({ manualAway: on }));
      } catch {
        /* kept for this session only */
      }
    },
  });
  const stopFriendTicks = friendActivity.start();
  const activity = new ActivityMonitor({ idleSeconds: () => powerMonitor.getSystemIdleTime(), onChange: (active) => hub?.setActive(active) });
  // Live Sync phase 1: the Live Event Server connection, only when a server is configured. It follows
  // the same shared projects as presence; without it (or when the server is down) nothing else changes.
  const liveUserFile = path.join(app.getPath("userData"), "teams-config.json");
  const liveConfig = resolveLiveUrl({ env: process.env, readFile, userFile: liveUserFile, bundledFile: path.join(app.getAppPath(), "teams-config.json"), packaged: app.isPackaged });
  // An installed app uses only the address its release ships: an older address left in the user's own settings
  // (from an earlier version or by hand) is removed, so an update never keeps it.
  if (liveConfig.staleUserUrl) {
    const cleaned = dropStaleLiveUrl(readFile(liveUserFile));
    if (cleaned !== null) {
      try {
        fs.writeFileSync(liveUserFile, cleaned);
      } catch {
        /* ignored anyway: the installed app never reads it */
      }
    }
  }
  const liveUrl = liveConfig.url;
  const sendToWindow = (channel: string, message: unknown) => {
    const window = getWindow();
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, message);
  };
  // Live Sync phase 2: teammates' agent status and activity (live-work.ts). The store only receives;
  // the publisher only sends this computer's own engine events and the user's own checklist changes.
  const workStore = new LiveWorkStore({
    selfId: () => service.currentUserId(),
    onChange: (projectId) => sendToWindow("teams:live", { type: "work", projectId, work: workStore.view(projectId) }),
  });
  // A teammate changed a checklist item: re-read the checklist from Supabase (the source of truth)
  // only if the change is newer than what is shown. Re-reading never publishes anything.
  const checklistVersion = (projectId: string, itemId: string): number | null =>
    service.view().checklist?.[projectId]?.items.find((i) => i.id === itemId)?.version ?? null;
  // Phase 8.9: structured cross-team messages (multiplayer/bridge-live.ts), checked against the project's membership.
  const bridgeLive = new BridgeLive({
    me: () => service.currentUserId(),
    membership: (projectId) => {
      const team = service.view().teams.find((t) => t.projects.some((p) => p.id === projectId));
      return team ? { projectId, members: new Map(team.members.map((m) => [m.userId, m.role])) } : null;
    },
    myTasks: (projectId) => new Set((service.view().teams.flatMap((t) => t.projects).find((p) => p.id === projectId)?.sharedTasks?.tasks ?? []).filter((t) => t.mine).map((t) => t.key)),
    callsLeft: () => 1,
    onChange: (projectId) => sendToWindow("teams:bridge", { projectId, messages: bridgeLive.view(projectId).map((e) => ({ ...e.message, disposition: e.disposition, at: e.at })) }),
  });
  const orchestration = new SharedOrchestration({
    link: (id) => service.sharedLinkFor(id)?.sharedProjectId ?? null,
    membership: (projectId) => {
      const team = service.view().teams.find((item) => item.projects.some((project) => project.id === projectId));
      const user = team?.members.find(({ isYou }) => isYou);
      if (!user || user.userId !== service.currentUserId()) return null;
      return { projectId, userId: user.userId, role: user.role,
        tasks: team?.projects.find(({ id }) => id === projectId)?.sharedTasks ?? null };
    },
    rpc: (fn, args) => service.orchestrationRpc(fn, args),
    changed: (projectId) => sendToWindow("teams:orchestration", { projectId }),
    notice: (projectId, key, version, status) => {
      const team = service.view().teams.find((item) => item.projects.some((project) => project.id === projectId));
      const from = service.currentUserId();
      if (!live?.isLive(projectId) || !from || !team) return;
      const to = team.members.filter(({ userId }) => userId !== from).slice(0, 16).map(({ userId }) => userId);
      if (!to.length) return;
      const message = buildMessage({ projectId, from, to, kind: "decision", ref: key, version, title: "Shared project resource " + status });
      void live.publish(projectId, "bridge.message", toPayload(message), wireId(message.id)).catch(() => undefined);
    },
  });
  const live: LiveSyncClient | null = liveUrl
    ? new LiveSyncClient({
        url: liveUrl,
        expectEnvironment: opts.flavor === "commercial" ? "commercial" : "dev",
        onRefused: (reason) => console.warn(`Live Sync is off: ${reason}`),
        createSocket: (u) => new WebSocket(u) as unknown as LiveSocket,
        getToken: () => service.accessToken(),
        onEvent: (event) => {
          if (event.kind === "live.test") return sendToWindow("teams:live", { type: "event", event });
          // Phase 8: a structured message from another member's team, checked and kept; never acted on by an AI.
          if (event.kind === "bridge.message") {
            const accepted = bridgeLive.receive(event);
            // The version on a revocation can equal the last announcement. The durable decision event
            // also invalidates it. A replayed notice can only request a fresh, authorized snapshot.
            if (event.payload.type === "decision" && typeof event.payload.ref === "string" && event.payload.ref.startsWith("vf7.") &&
              (accepted.accepted || accepted.why === "stale")) orchestration.invalidate(event.projectId);
            return;
          }
          if (event.kind === "checklist.changed") {
            const itemId = typeof event.payload.itemId === "string" ? event.payload.itemId : "";
            const version = typeof event.payload.version === "number" ? event.payload.version : 0;
            const known = checklistVersion(event.projectId, itemId);
            if (known === null || known < version) void service.refreshChecklist(event.projectId);
            return;
          }
          workStore.apply(event);
        },
        onSnapshot: (snapshot) => workStore.snapshot(snapshot),
        onState: (state) => {
          sendToWindow("teams:live", { type: "state", state });
          for (const [projectId, p] of Object.entries(state.projects)) {
            workStore.setLive(projectId, state.connection === "live" && p === "live");
            // Access ended: nothing of the project's live work stays shown.
            if (p === "forbidden") { workStore.forget(projectId); bridgeLive.forget(projectId); orchestration.forget(projectId); }
          }
        },
        // Joined again after a connection loss: read the current checklist and briefs, and send this
        // computer's current agent status again (stable ids, so nothing is shown twice).
        onJoined: (projectId, first) => {
          workPublisher.rejoined(projectId);
          void orchestration.refresh(projectId);
          void service.refreshTrees(projectId);
          if (!first) {
            void service.refreshChecklist(projectId);
            void service.refreshBriefs(projectId);
          }
        },
        // Events may have been missed while disconnected: reload the project's shared state.
        onResync: (projectId) => {
          void service.refreshBriefs(projectId);
          void service.refreshChat(projectId);
          void service.refreshChecklist(projectId);
          orchestration.invalidate(projectId);
          void service.refreshTrees(projectId);
          sendToWindow("teams:live", { type: "resync", projectId });
        },
      })
    : null;
  const workPublisher = new LiveWorkPublisher({
    linkFor: (localProjectId) => (live ? service.linkFor(localProjectId) : null),
    isLive: (projectId) => live?.isLive(projectId) ?? false,
    publish: (projectId, kind, payload, id) => (live ? live.publish(projectId, kind, payload, id) : Promise.reject(new Error("not_configured"))),
    sendsModel: () => live?.supports("agent.model") ?? false,
    onLocal: (_projectId, event) => workStore.apply(event),
  });
  // Universal Workspace phase 4: the same work, durably and in order, for teammates who were offline
  // (catch-up), plus the workspace version this computer's copy reached. No AI calls (work-log.ts).
  const workLog: WorkLogPublisher = new WorkLogPublisher({
    linkFor: (localProjectId) => service.sharedLinkFor(localProjectId),
    append: (projectId, opId, kind, info) => service.appendWorkEvent(projectId, opId, kind, info),
    file: path.join(dir(), "work-outbox.json"),
    // Entries belong to the account (and backend) they were made under and are never sent under another one.
    owner: (): string | null => {
      const c = config();
      const user: string | null = service.currentUserId();
      return c.ok && user ? `${new URL(c.config.url).host}|${user}` : null;
    },
    onLost: (projectId: string, count: number): void => {
      console.warn(`[work-log] ${count} critical entries for project ${projectId} were given up at the outbox limit`);
      sendToWindow("teams:event", { view: service.view() });
    },
    permanent: (error) => /not_project_member|project_read_only|bad_work_event|PGRST202/.test(`${(error as { code?: string })?.code ?? ""} ${(error as Error)?.message ?? ""}`),
  });
  // The user's own checklist change: publish each item whose version changed, so teammates re-read it.
  const checklistVersions = () => {
    const out = new Map<string, { projectId: string; version: number }>();
    for (const [projectId, c] of Object.entries(service.view().checklist ?? {})) for (const i of c.items) out.set(i.id, { projectId, version: i.version });
    return out;
  };
  const publishingChecklist = async <T>(change: () => Promise<T>): Promise<T> => {
    const before = live ? checklistVersions() : null;
    const result = await change();
    if (before) for (const [itemId, now] of checklistVersions()) if ((before.get(itemId)?.version ?? 0) < now.version) workPublisher.checklistChanged(now.projectId, itemId, now.version);
    return result;
  };
  const publisher: BriefPublisher = new BriefPublisher({
    ...fileOutbox(path.join(dir(), "briefs.json")),
    // The loggbok needs only the shared project, so a project shared without a folder also publishes.
    linkFor: (localProjectId) => service.sharedLinkFor(localProjectId),
    branchOf: (folder) => (folder ? service.branchOf(folder) : Promise.resolve(null)),
    send: (state) => service.publishBrief(state),
    currentUserId: () => service.currentUserId(),
    onChange: () => service.notifyLocalBriefs(),
  });
  const coordinator = new ReservationCoordinator({
    rpc: (fn, args) => service.reservationRpc(fn, args),
    linkFor: (localProjectId) => service.linkFor(localProjectId),
    branchOf: (folder) => service.branchOf(folder),
    onChange: (projectId) => void service.refreshBriefs(projectId),
  });
  // Universal Workspace phase 5: shared tasks, claimed by each run before it starts (shared-tasks.ts).
  const sharedTasks = new SharedTaskCoordinator({
    rpc: (fn, args) => service.reservationRpc(fn, args),
    linkFor: (localProjectId) => service.linkFor(localProjectId),
    onChange: (projectId) => void service.refreshBriefs(projectId),
  });
  // Live Sync phase 3: the shared task register (planned and active tasks, overlap check before assignment).
  const registry = new TaskRegistryClient({
    rpc: (fn, args) => service.reservationRpc(fn, args),
    linkFor: (localProjectId) => service.linkFor(localProjectId),
  });
  // The live view (main/live): created below, after the service it reads through.
  let liveRef: LiveService | null = null;
  const incomingPause = new IncomingPauseStore(path.join(app.getPath("userData"), "incoming-pause.json"));
  const service = new TeamsService({
    incomingPause,
    // Ending a pause reads the Live view's change list once, so what changed meanwhile shows.
    onIncomingPause: (id, paused) => { if (!paused) void liveRef?.catchUp(id).catch(() => undefined); },
    ...(oauthWiring ? { oauth: oauthWiring } : {}),
    localBriefs: (projectId) => publisher.forProject(projectId).map((b) => ({ runId: b.runId, title: b.title, status: b.status, outcome: b.outcome, updatedAt: b.updatedAt, sync: b.sync, error: b.error })),
    onPresenceTargets: (targets: PresenceTarget[]) => {
      live?.setProjects(targets.map((t) => t.projectId));
      // Signed out, or no shared projects: nothing of teammates' live work stays shown.
      if (targets.length === 0) workStore.forget();
      if (targets.length === 0) hub?.setTargets([]);
      else ensureHub()?.setTargets(targets);
    },
    // Friend requests and team invitations arrive live on the user's own topic (the 20-second
    // poll below stays as the fallback).
    // Friends' online status: share mine and watch my accepted friends'.
    onFriendTargets: (selfId: string | null, friendIds: string[]) => {
      if (selfId) ensureHub()?.setFriends(selfId, friendIds);
      else hub?.setFriends(null);
    },
    onInbox: (userId: string | null) => {
      if (userId) ensureHub()?.setInbox(userId);
      else hub?.setInbox(null);
    },
    config,
    fetch: fetchImpl,
    sessions: new SessionStore(path.join(dir(), "session.bin"), {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (text) => safeStorage.encryptString(text),
      decrypt: (data) => safeStorage.decryptString(data),
    }, { tokensOnServer: opts.tokensOnServer === true }),
    links: new LinkStore(path.join(dir(), "links.json")),
    joins: new JoinStore(path.join(dir(), "joins.json")),
    git: gitRunner(() => toolEnvironment.env()),
    caseInsensitivePaths: process.platform === "win32" || process.platform === "darwin",
    // The web app runs this code inside the page, so its own address is the one the link should point to.
    inviteBase: () => inviteLinkBase(process.env.ORQESTRA_WEB_URL) ?? inviteLinkBase((globalThis as { location?: { origin?: string } }).location?.origin),
    reposFolder: () => reposFolder(app.getPath("userData")),
    spawnGit: gitSpawner(() => toolEnvironment.env(), process.env.ORQESTRA_GIT_URL_BASE || null),
    grantCheckout: (localProjectId, folder) => grantCheckout(localProjectId, folder),
    // Remote and managed workspaces (phase 3): each project's copy in the app's own data.
    workspaceDir: (sharedProjectId) => path.join(app.getPath("userData"), "workspaces", "remote", sharedProjectId),
    seedFolder: (localProjectId) => seedFolder(localProjectId),
    userFolder: (localProjectId) => userFolder(localProjectId),
    appDataDir: app.getPath("userData"),
    releaseCopy: (localProjectId, copy) => releaseCopy(localProjectId, copy),
    githubShare: (localProjectId) => githubShare(localProjectId),
    workLogFile: path.join(dir(), "work-log.json"),
    onWorkspaceVersion: (sharedProjectId, userId, version, files) => workLog.versionReached(sharedProjectId, userId, version, files),
    workLogLost: (): Record<string, number> => workLog.lostView(),
    emit: (view) => {
      const window = getWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send("teams:event", { view });
      // The live view reads each shared project's mode now and then (a select, at most every five minutes).
      const ids = (view as { teams?: { projects?: { id: string; workspace?: { kind?: string; status?: string } | null }[] }[] }).teams?.flatMap((t) => t.projects ?? []).filter((p) => p.workspace?.kind === "managed" && p.workspace.status === "ready").map((p) => p.id) ?? [];
      if (ids.length) void liveRef?.attach(ids).catch(() => undefined);
    },
    onHostingChanged: (sharedProjectId) => {
      const window = getWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send("hosting:changed", { sharedProjectId });
    },
    onLiveSignal: (projectId, kind) => {
      try {
        liveRef?.signal(projectId, kind);
      } catch {
        /* a project without a live view */
      }
    },
  });
  service.setMyStatus(friendActivity.current());
  const guard = (event: IpcMainInvokeEvent) => {
    if (!isTrusted(event)) throw new Error("Rejected IPC from an untrusted sender.");
  };
  ipcMain.handle("teams:status", async (event, refresh: unknown) => {
    guard(event);
    if (refresh !== true) return service.view();
    const view = await service.refresh();
    // A join kept from before a restart that waits for GitHub is watched again.
    watchGithubForJoins();
    return view;
  });
  // The 0rqestra account (also used by Teams). Passwords come straight from the account form and go
  // only to Supabase: they are never logged, saved or sent back to the window.
  ipcMain.handle("teams:register", (event, email: unknown, username: unknown, password: unknown, confirm: unknown) => {
    guard(event);
    return service.register(email, username, password, confirm);
  });
  ipcMain.handle("teams:sign-in", (event, email: unknown, password: unknown, options: unknown) => {
    guard(event);
    return service.signInWithPassword(email, password, { keep: (options as { keep?: unknown } | null)?.keep !== false });
  });
  // Sign-in with Google. The web app gets where to send the window; it comes back to the app (finishOAuth). The desktop
  // app opens the system browser and waits here for the answer on the loopback address, then returns the new view.
  ipcMain.handle("teams:oauth-start", async (event, provider: unknown) => {
    guard(event);
    const lb = opts.oauthLoopback;
    if (!lb) return service.startOAuth(provider);
    loopbackOpen?.close();
    const server = await lb.open();
    loopbackOpen = server;
    loopbackRedirect = server.redirectTo;
    try {
      const { url } = await service.startOAuth(provider);
      await lb.browse(url);
      const back = await server.result;
      if (loopbackOpen !== server) return { view: service.view() }; // a newer sign-in took over
      return { view: await service.finishOAuth(back) };
    } finally {
      server.close();
      if (loopbackOpen === server) loopbackOpen = null;
    }
  });
  ipcMain.handle("teams:oauth-cancel", (event) => {
    guard(event);
    loopbackOpen?.close();
    return true;
  });
  ipcMain.handle("teams:reset-password", (event, email: unknown) => {
    guard(event);
    return service.requestPasswordReset(email);
  });
  ipcMain.handle("teams:set-password", (event, password: unknown, confirm: unknown) => {
    guard(event);
    return service.setPassword(password, confirm);
  });
  ipcMain.handle("teams:resend-code", (event) => {
    guard(event);
    return service.resendCode();
  });
  ipcMain.handle("teams:verify-code", (event, code: unknown, options: unknown) => {
    guard(event);
    return service.verifyCode(code, { keep: (options as { keep?: unknown } | null)?.keep !== false });
  });
  ipcMain.handle("teams:cancel-code", (event) => {
    guard(event);
    return service.cancelCode();
  });
  ipcMain.handle("teams:sign-out", (event) => {
    guard(event);
    return service.signOut();
  });
  ipcMain.handle("teams:create-team", (event, name: unknown) => {
    guard(event);
    return service.createTeam(name);
  });
  // Team chat: send a message (or a Manager summary the user chose to share), and read it again.
  ipcMain.handle("teams:send-message", (event, projectId: unknown, body: unknown, kind: unknown) => {
    guard(event);
    return service.sendTeamMessage(projectId, body, kind);
  });
  // The shared checklist: every change goes through the server's functions (members only).
  ipcMain.handle("teams:checklist-add", (event, projectId: unknown, item: unknown) => {
    guard(event);
    return publishingChecklist(() => service.addChecklistItem(projectId, item));
  });
  ipcMain.handle("teams:checklist-update", (event, itemId: unknown, item: unknown) => {
    guard(event);
    return publishingChecklist(() => service.updateChecklistItem(itemId, item));
  });
  ipcMain.handle("teams:checklist-status", (event, itemId: unknown, status: unknown, reason: unknown) => {
    guard(event);
    return publishingChecklist(() => service.setChecklistStatus(itemId, status, reason));
  });
  ipcMain.handle("teams:checklist-claim", (event, itemId: unknown) => {
    guard(event);
    return publishingChecklist(() => service.claimChecklistItem(itemId));
  });
  ipcMain.handle("teams:checklist-archive", (event, itemId: unknown, archived: unknown) => {
    guard(event);
    return publishingChecklist(() => service.archiveChecklistItem(itemId, archived));
  });
  ipcMain.handle("teams:checklist-link-run", (event, itemId: unknown, runId: unknown) => {
    guard(event);
    return publishingChecklist(() => service.linkChecklistRun(itemId, runId));
  });
  ipcMain.handle("teams:checklist-refresh", async (event, projectId: unknown) => {
    guard(event);
    await service.refreshChecklist(typeof projectId === "string" ? projectId : undefined);
    return service.view();
  });
  ipcMain.handle("teams:refresh-chat", async (event, projectId: unknown) => {
    guard(event);
    await service.refreshChat(typeof projectId === "string" ? projectId : undefined);
    return service.view();
  });
  ipcMain.handle("teams:create-invite", (event, teamId: unknown, email: unknown) => {
    guard(event);
    return service.createInvite(teamId, email);
  });
  ipcMain.handle("teams:create-invite-link", (event, options: unknown) => {
    guard(event);
    return service.createInviteLink(options).then((r) => ({ invite: { id: r.invite.id, link: r.invite.link ?? null, code: r.invite.link ? null : r.invite.code, expiresAt: r.invite.expiresAt, maxUses: r.invite.maxUses ?? 1 }, view: r.view }));
  });
  ipcMain.handle("teams:copy-invite", async (event, inviteId: unknown) => {
    guard(event);
    const text = service.inviteText(inviteId);
    const web = globalThis as { location?: { origin?: string }; navigator?: { clipboard?: { writeText?: (value: string) => Promise<void> } } };
    const browserClip = web.navigator?.clipboard;
    return writeInviteToClipboard(text, {
      webOrigin: web.location?.origin ?? null,
      browserWriteText: browserClip && typeof browserClip.writeText === "function" ? (v) => browserClip.writeText!(v) : null,
      osWriteText: (v) => clipboard.writeText(v),
    });
  });
  ipcMain.handle("teams:revoke-invite", (event, inviteId: unknown) => {
    guard(event);
    return service.revokeInvite(inviteId);
  });
  ipcMain.handle("teams:accept-invite", (event, code: unknown) => {
    guard(event);
    return service.acceptInvite(code);
  });
  // Username, friends and team invitations to friends. The window sends usernames and ids only.
  ipcMain.handle("teams:set-username", (event, name: unknown) => {
    guard(event);
    return service.setUsername(name);
  });
  ipcMain.handle("teams:add-friend", (event, username: unknown) => {
    guard(event);
    return service.sendFriendRequest(username);
  });
  ipcMain.handle("teams:find-friend", (event, username: unknown) => {
    guard(event);
    return service.findFriend(username);
  });
  ipcMain.handle("teams:cancel-friend", (event, userId: unknown) => {
    guard(event);
    return service.cancelFriendRequest(userId);
  });
  ipcMain.handle("teams:respond-friend", (event, requestId: unknown, accept: unknown) => {
    guard(event);
    return service.respondFriend(requestId, accept);
  });
  ipcMain.handle("teams:remove-friend", (event, userId: unknown) => {
    guard(event);
    return service.removeFriend(userId);
  });
  ipcMain.handle("teams:invite-friend", (event, teamId: unknown, userId: unknown) => {
    guard(event);
    return service.inviteFriend(teamId, userId);
  });
  ipcMain.handle("teams:respond-team-invite", (event, inviteId: unknown, accept: unknown) => {
    guard(event);
    return service.respondTeamInvite(inviteId, accept);
  });
  ipcMain.handle("teams:revoke-team-invite", (event, inviteId: unknown) => {
    guard(event);
    return service.revokeTeamInvite(inviteId);
  });
  // Starting a project together with a friend: one shared project, invited by id.
  ipcMain.handle("teams:start-project-together", (event, input: unknown) => {
    guard(event);
    return service.startProjectTogether(input);
  });
  // A join that waits for a GitHub sign-in resumes by itself once gh reports one (checked every 5 s
  // while such a join exists, for at most 15 minutes). A sign-in that was already there when the
  // clone failed means missing access instead: then only Retry starts it again.
  let githubWatch: ReturnType<typeof setInterval> | null = null;
  function watchGithubForJoins(): void {
    if (githubWatch || !service.waitingForGithub()) return;
    const github = new GithubClient();
    let last: boolean | null = null;
    const started = Date.now();
    let checking = false;
    githubWatch = setInterval(() => {
      if (checking) return;
      if (!service.waitingForGithub() || Date.now() - started > 15 * 60_000) {
        clearInterval(githubWatch!);
        githubWatch = null;
        return;
      }
      checking = true;
      github.status().then((st) => {
        if (last === false && st.signedIn) service.resumeJoins("github");
        last = st.signedIn;
      }).catch(() => undefined).finally(() => { checking = false; });
    }, 5_000);
  }
  ipcMain.handle("teams:respond-project-invite", (event, inviteId: unknown, accept: unknown) => {
    guard(event);
    return service.respondProjectInvite(inviteId, accept);
  });
  // Accept & Join Project: accepts and connects this computer to the project's workspace without asking
  // for a folder, repository, branch or server (project-join.ts). Returns the join; when it is
  // "joined" the window adds and opens the project, then calls teams:finish-join.
  ipcMain.handle("teams:join-project", async (event, inviteId: unknown) => {
    guard(event);
    const r = await service.joinProject(inviteId);
    watchGithubForJoins();
    return r;
  });
  ipcMain.handle("teams:retry-join", async (event, inviteId: unknown) => {
    guard(event);
    const r = await service.retryJoin(inviteId);
    watchGithubForJoins();
    return r;
  });
  // Remote and managed workspaces (phase 3). The window sends ids only; the owner's own server address is
  // checked in the main process (https only) and stored without any credential.
  ipcMain.handle("teams:workspace-setup", (event, input: unknown) => {
    guard(event);
    return service.setupProjectWorkspace(input);
  });
  // The person's own folder as the shared one: what it would do (to confirm), then the switch. The window sends ids only.
  ipcMain.handle("teams:workspace-plan-folder", (event, sharedProjectId: unknown, localProjectId: unknown, choiceId: unknown) => {
    guard(event);
    return service.planSharedFolder(sharedProjectId, localProjectId, typeof choiceId === "string" && choiceId ? folderChoices.resolve(choiceId) : null);
  });
  ipcMain.handle("teams:workspace-share-folder", (event, token: unknown) => {
    guard(event);
    return service.shareFolder(token);
  });
  // A join that asked for a folder: the confirmed plan's token, or null to keep the files in 0rqestra.
  ipcMain.handle("teams:join-folder", (event, inviteId: unknown, token: unknown) => {
    guard(event);
    return service.joinFolder(inviteId, typeof token === "string" && token ? token : null);
  });
  ipcMain.handle("teams:workspace-pull", (event, sharedProjectId: unknown) => {
    guard(event);
    return service.pullWorkspace(sharedProjectId);
  });
  ipcMain.handle("teams:workspace-push", (event, sharedProjectId: unknown) => {
    guard(event);
    return service.pushWorkspace(sharedProjectId);
  });
  // Phase 4: Sync now, choosing which version of a conflicting file stays, and the team's work log.
  ipcMain.handle("teams:workspace-sync", (event, sharedProjectId: unknown) => {
    guard(event);
    return service.syncWorkspace(sharedProjectId);
  });
  ipcMain.handle("teams:workspace-resolve", (event, sharedProjectId: unknown, conflictId: unknown, choice: unknown) => {
    guard(event);
    return service.resolveWorkspaceConflict(sharedProjectId, conflictId, choice);
  });
  // A teammate's tool settings wait for the person: read the waiting version, then use it or keep what is here.
  ipcMain.handle("teams:workspace-held-text", (event, sharedProjectId: unknown, heldId: unknown) => {
    guard(event);
    return service.heldWorkspaceText(sharedProjectId, heldId);
  });
  ipcMain.handle("teams:workspace-held-decide", (event, sharedProjectId: unknown, heldId: unknown, choice: unknown) => {
    guard(event);
    return service.decideHeldWorkspaceChange(sharedProjectId, heldId, choice);
  });
  ipcMain.handle("teams:workspace-deletions", (event, sharedProjectId: unknown, listId: unknown, choice: unknown) => {
    guard(event);
    return service.decideWorkspaceDeletions(sharedProjectId, listId, choice);
  });
  // Phase 6: projects created in 0rqestra Cloud or on a workspace server, workspace admins, shared
  // version history, restore and backups.
  ipcMain.handle("teams:create-workspace-project", (event, input: unknown) => {
    guard(event);
    return service.createWorkspaceProject(input);
  });
  // Areas: notes and focus. The structure (create, rename, remove) is saved when the owner approves a proposal.
  ipcMain.handle("teams:area-notes", (event, sharedProjectId: unknown, key: unknown, version: unknown, patch: unknown) => {
    guard(event);
    return service.updateAreaNotes(sharedProjectId, key, version, patch);
  });
  // Areas: suggest a split (rules first, the Manager's model only when they find no clear structure or on "Suggest better"),
  // and save what the owner approves. Nothing is sent to the database before the approval.
  const proposer = new AreaProposer({
    counts: (local) => {
      const link = service.linkFor(local);
      return link?.path ? topFolders(link.path) : {};
    },
    name: (local) => service.view().teams.flatMap((t) => t.projects).find((p) => p.link?.localProjectId === local)?.name ?? "this project",
    cache: new FileProposalCache(path.join(dir(), "area-proposals.json")),
    ...(opts.askModel ? { ask: opts.askModel } : {}),
  });
  ipcMain.handle("teams:area-propose", (event, local: unknown, goal: unknown, better: unknown, provider: unknown, model: unknown) => {
    guard(event);
    if (typeof local !== "string" || !service.linkFor(local)) throw new Error("This project is not shared with a team.");
    return proposer.propose({ projectId: local, goal: typeof goal === "string" ? goal : "", better: better === true, provider: typeof provider === "string" ? (provider as never) : null, model: typeof model === "string" ? model : null });
  });
  ipcMain.handle("teams:area-approve", (event, sharedProjectId: unknown, areas: unknown) => {
    guard(event);
    return service.saveAreas(sharedProjectId, areas);
  });
  // Share: "plan" lists what would be shared and copies nothing; "send" shares exactly that plan. A person presses both, never an agent.
  const shares = new ShareService();
  ipcMain.handle("teams:share-plan", async (event, sharedProjectId: unknown, areaKey: unknown) => {
    guard(event);
    const { transport, paths, refresh } = service.shareTransportFor(sharedProjectId, areaKey);
    // GitHub: whether the person is signed in is looked at now, so a closed button says why.
    await refresh();
    const prepared = await shares.prepare(transport, paths, { areaKey: String(areaKey), announce: (a) => service.announceShareChecked(sharedProjectId, a) });
    // What the window shows before the click; the announcement is checked again when it is sent.
    return { ...prepared, gate: { unverified: service.shareGateFor(sharedProjectId, areaKey).unverified } };
  });
  // Bring into my folder: the shared apply step. "preview" writes nothing; "run" applies only what the person chose, after the click.
  const applies = new ApplyService();
  ipcMain.handle("teams:apply-preview", async (event, sharedProjectId: unknown, areaKey: unknown, shareId?: unknown) => {
    guard(event);
    const { transport, via, paths, workDir, dir, refresh } = service.shareTransportFor(sharedProjectId, areaKey);
    if (!workDir || !transport.incoming) throw new Error("This project has no folder on this computer to bring files into.");
    await refresh();
    // GitHub: the branch and commit come from the team's announcement (the database), never from the window.
    const which = via === "github" ? service.shareToBringIn(sharedProjectId, areaKey, shareId) : {};
    return applies.prepare({ folder: workDir, set: await transport.incoming({ paths, ...which }), applied: new AppliedState(path.join(dir, "share", "applied.json")), backupDir: path.join(dir, "share", "backup") });
  });
  ipcMain.handle("teams:apply-run", (event, previewId: unknown, choices: unknown) => {
    guard(event);
    return applies.apply(previewId, choices);
  });
  ipcMain.handle("teams:share-send", (event, planId: unknown, note: unknown) => {
    guard(event);
    return shares.send(planId, note);
  });
  ipcMain.handle("teams:incoming-pause", (event, sharedProjectId: unknown, paused: unknown) => {
    guard(event);
    return service.setIncomingPaused(sharedProjectId, paused);
  });
  ipcMain.handle("teams:area-focus", (event, localProjectId: unknown, key: unknown) => {
    guard(event);
    return service.setAreaFocus(localProjectId, key);
  });
  ipcMain.handle("teams:workspace-admin", (event, sharedProjectId: unknown, userId: unknown, allowed: unknown) => {
    guard(event);
    return service.setWorkspaceAdmin(sharedProjectId, userId, allowed);
  });
  ipcMain.handle("teams:workspace-history", (event, sharedProjectId: unknown, rel: unknown) => {
    guard(event);
    return service.workspaceHistory(sharedProjectId, rel);
  });
  ipcMain.handle("teams:workspace-restore-file", (event, sharedProjectId: unknown, rel: unknown, version: unknown) => {
    guard(event);
    return service.restoreWorkspaceFile(sharedProjectId, rel, version);
  });
  ipcMain.handle("teams:workspace-restore-version", (event, sharedProjectId: unknown, version: unknown) => {
    guard(event);
    return service.restoreWorkspaceVersion(sharedProjectId, version);
  });
  ipcMain.handle("teams:workspace-backups", (event, sharedProjectId: unknown) => {
    guard(event);
    return service.workspaceBackups(sharedProjectId);
  });
  ipcMain.handle("teams:workspace-backup", (event, sharedProjectId: unknown) => {
    guard(event);
    return service.backupWorkspace(sharedProjectId);
  });
  ipcMain.handle("teams:workspace-restore-backup", (event, sharedProjectId: unknown, backupId: unknown) => {
    guard(event);
    return service.restoreWorkspaceBackup(sharedProjectId, backupId);
  });
  ipcMain.handle("teams:work-log", (event, sharedProjectId: unknown) => {
    guard(event);
    return service.catchUpWorkLog(sharedProjectId);
  });
  ipcMain.handle("teams:workspace-access", (event, sharedProjectId: unknown, userId: unknown, allowed: unknown) => {
    guard(event);
    return service.setWorkspaceAccess(sharedProjectId, userId, allowed);
  });
  ipcMain.handle("teams:workspace-config", (event) => {
    guard(event);
    return { managed: service.workspacesAvailable() };
  });
  ipcMain.handle("teams:finish-join", (event, inviteId: unknown) => {
    guard(event);
    return service.finishJoin(inviteId);
  });
  ipcMain.handle("teams:revoke-project-invite", (event, inviteId: unknown) => {
    guard(event);
    return service.revokeProjectInvite(inviteId);
  });
  // Opens a shared project on this computer: its repository is cloned (or the existing copy reused)
  // into the folder for repositories. The window sends the shared project's id only.
  ipcMain.handle("teams:open-shared", (event, sharedProjectId: unknown) => {
    guard(event);
    return service.openSharedProject(sharedProjectId);
  });
  ipcMain.handle("teams:sync-shared", (event, sharedProjectId: unknown) => {
    guard(event);
    return service.syncSharedProject(sharedProjectId);
  });
  // The shared agent tree: saved with the version it was based on (see save_project_tree).
  ipcMain.handle("teams:save-tree", (event, sharedProjectId: unknown, graph: unknown, baseVersion: unknown) => {
    guard(event);
    return service.saveTree(sharedProjectId, graph, baseVersion);
  });
  ipcMain.handle("teams:refresh-tree", async (event, sharedProjectId: unknown) => {
    guard(event);
    await service.refreshTrees(typeof sharedProjectId === "string" ? sharedProjectId : undefined);
    return service.view();
  });
  // The checkout chosen in the app's own folder menu (by id; the window never sends a path).
  ipcMain.handle("teams:choose-checkout", async (event, choiceId: unknown) => {
    guard(event);
    return service.inspectFolder(folderChoices.resolve(choiceId));
  });
  // The project's own git checkout, from the folders it already works in: no folder dialog. Null when
  // none of them is a git repository with a GitHub remote.
  ipcMain.handle("teams:project-checkout", async (event, localProjectId: unknown) => {
    guard(event);
    if (typeof localProjectId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(localProjectId)) return null;
    for (const folder of projectFolders(localProjectId)) {
      try {
        const s = await service.inspectFolder(folder);
        if (s?.repo || s?.needsRemoteChoice) return s;
      } catch {
        // not a git checkout: try the next folder
      }
    }
    return null;
  });
  // Re-describes an already chosen folder with a specific remote (when its remotes disagree).
  ipcMain.handle("teams:choose-remote", (event, selectionId: unknown, remote: unknown) => {
    guard(event);
    return service.describeSelection(selectionId, remote);
  });
  ipcMain.handle("teams:register-project", (event, payload: unknown) => {
    guard(event);
    return service.registerProject(payload);
  });
  // A member's own Manager chat in a shared project is private: nothing about it (its messages, its
  // answers, whether it failed) is published to the team. Only approved team runs publish a brief.
  ipcMain.handle("teams:set-avatar", (event, avatar: unknown) => {
    guard(event);
    return service.setMyAvatar(avatar);
  });
  ipcMain.handle("teams:link-without-checkout", (event, sharedProjectId: unknown, localProjectId: unknown) => {
    guard(event);
    return service.linkWithoutCheckout(sharedProjectId, localProjectId);
  });
  ipcMain.handle("teams:link-checkout", (event, payload: unknown) => {
    guard(event);
    return service.linkCheckout(payload);
  });
  // Managing a team: the window sends ids only; the database enforces who may do what.
  ipcMain.handle("teams:remove-member", (event, teamId: unknown, userId: unknown) => {
    guard(event);
    return service.removeMember(teamId, userId);
  });
  ipcMain.handle("teams:leave-team", (event, teamId: unknown) => {
    guard(event);
    return service.leaveTeam(teamId);
  });
  ipcMain.handle("teams:set-member-role", (event, teamId: unknown, userId: unknown, role: unknown) => {
    guard(event);
    return service.setMemberRole(teamId, userId, role);
  });
  ipcMain.handle("teams:offer-ownership", (event, teamId: unknown, userId: unknown) => {
    guard(event);
    return service.offerOwnership(teamId, userId);
  });
  ipcMain.handle("teams:cancel-ownership-offer", (event, teamId: unknown) => {
    guard(event);
    return service.cancelOwnershipOffer(teamId);
  });
  ipcMain.handle("teams:answer-ownership", (event, teamId: unknown, accept: unknown) => {
    guard(event);
    return service.answerOwnership(teamId, accept);
  });
  ipcMain.handle("teams:delete-team", (event, teamId: unknown) => {
    guard(event);
    return service.deleteTeam(teamId);
  });
  // Deleting a project for good: three separate steps, each checked again by the database. Only the app's own window can take them.
  ipcMain.handle("teams:deletion-begin", (event, kind: unknown, project: unknown, name: unknown) => {
    guard(event);
    return service.beginDeletion(kind, project, name);
  });
  ipcMain.handle("teams:deletion-acknowledge", (event, session: unknown) => {
    guard(event);
    return service.acknowledgeDeletion(session);
  });
  ipcMain.handle("teams:deletion-cancel", (event, session: unknown) => {
    guard(event);
    return service.cancelDeletion(session);
  });
  ipcMain.handle("teams:deletion-confirm", (event, session: unknown, typed: unknown) => {
    guard(event);
    return service.confirmDeletion(session, typed);
  });
  ipcMain.handle("teams:deletion-retry", (event, id: unknown) => {
    guard(event);
    return service.retryDeletion(id);
  });
  ipcMain.handle("teams:deleted-projects", (event, ids: unknown) => {
    guard(event);
    return service.deletedProjects(ids);
  });
  ipcMain.handle("teams:unlink", (event, sharedProjectId: unknown) => {
    guard(event);
    return service.unlink(sharedProjectId);
  });
  // Phase 4: catch-up, read tracking, and one teammate's current work. All read-only except the
  // read state, which only ever records what this account was shown.
  ipcMain.handle("teams:catch-up", (event, projectId: unknown) => {
    guard(event);
    return service.catchUp(projectId);
  });
  ipcMain.handle("teams:mark-seen", (event, projectId: unknown, items: unknown) => {
    guard(event);
    return service.markSeen(projectId, items);
  });
  // Catch-up messages are written to disk here before they are marked seen (see catch-up-log.ts).
  const catchUps = new CatchUpLog(path.join(dir(), "catch-up.json"));
  ipcMain.handle("teams:keep-catch-up", (event, localProjectId: unknown, message: unknown) => {
    guard(event);
    catchUps.keep(parseKept(localProjectId, message));
    return true;
  });
  ipcMain.handle("teams:kept-catch-ups", (event) => {
    guard(event);
    return catchUps.all();
  });
  // Live Sync phase 3: a plan shown in the chat is registered as planned work and checked for overlaps
  // with teammates' planned and active tasks before anyone assigns it. Solo projects answer { kind: "solo" }.
  ipcMain.handle("teams:check-plan", async (event, payload: unknown) => {
    guard(event);
    const v = (payload ?? {}) as { runId?: unknown; projectId?: unknown; plan?: unknown };
    if (typeof v.runId !== "string" || typeof v.projectId !== "string") throw new Error("Invalid plan check.");
    const result = await registry.checkPlan({ runId: v.runId, localProjectId: v.projectId, plan: v.plan });
    if (result.kind !== "solo") void service.refreshBriefs(service.linkFor(v.projectId)?.sharedProjectId);
    return result;
  });
  ipcMain.handle("teams:teammate-work", (event, projectId: unknown, userId: unknown) => {
    guard(event);
    return service.teammateWork(projectId, userId);
  });
  ipcMain.handle("teams:logbook", (event, projectId: unknown, userId: unknown) => {
    guard(event);
    return service.logbook(projectId, userId);
  });
  // Input in the window (throttled there): resets an automatic Idle or Away to Online.
  ipcMain.handle("teams:activity", (event) => {
    guard(event);
    friendActivity.record();
    void service.touchLastActive();
    return true;
  });
  ipcMain.handle("teams:send-note", (event, projectId: unknown, recipientId: unknown, body: unknown) => {
    guard(event);
    return service.sendProjectNote(projectId, recipientId, body);
  });
  ipcMain.handle("teams:mark-notes-read", (event, ids: unknown) => {
    guard(event);
    return service.markNotesRead(ids);
  });
  ipcMain.handle("teams:share-last-active", (event, on: unknown) => {
    guard(event);
    return service.setShareLastActive(on);
  });
  ipcMain.handle("teams:set-away", (event, on: unknown) => {
    guard(event);
    friendActivity.setManualAway(on === true);
    return service.view();
  });
  // Live Sync phase 1: send a test event to the other members of a shared project, and read the state.
  ipcMain.handle("teams:live-test", async (event, projectId: unknown, message: unknown) => {
    guard(event);
    if (!live) return { ok: false, error: "not_configured" };
    if (typeof projectId !== "string" || typeof message !== "string") return { ok: false, error: "invalid_message" };
    try {
      return { ok: true, seq: (await live.publishTest(projectId, message)).seq };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "failed" };
    }
  });
  ipcMain.handle("teams:live-state", (event) => {
    guard(event);
    return live ? live.state() : { connection: "off", projects: {} };
  });
  // Live Sync phase 2: teammates' agents and the activity feed of a shared project (null: Live Sync off).
  ipcMain.handle("teams:live-work", (event, projectId: unknown) => {
    guard(event);
    if (!live || typeof projectId !== "string") return null;
    return workStore.view(projectId);
  });
  ipcMain.handle("teams:open-checkout", async (event, sharedProjectId: unknown) => {
    guard(event);
    const folder = service.linkedFolder(sharedProjectId);
    if (!folder) return false;
    return (await shell.openPath(folder)) === "";
  });
  void app.whenReady().then(() => {
    activity.start();
    const wake = () => {
      activity.check();
      hub?.nudge();
      live?.nudge();
    };
    powerMonitor.on("resume", wake);
    powerMonitor.on("unlock-screen", wake);
  });
  // Keep the Realtime channels authorized as the session token is renewed.
  const tokenTimer = setInterval(() => void hub?.refreshToken(), 4 * 60_000);
  // A safety net: re-read the teams (members, briefs, reservations) once a minute, in case a change
  // broadcast was missed.
  // While Realtime is live, every change arrives as a broadcast and the safety net runs every third minute.
  let lastFull = Date.now();
  const briefsTimer = setInterval(() => {
    if (!service.currentUserId() || (realtimeLive && Date.now() - lastFull < 3 * 60_000 - 1_000)) return;
    lastFull = Date.now();
    void service.refresh();
  }, 60_000);
  // Friend requests and team invitations arrive without a restart: read every 20 seconds, or every minute
  // while Realtime is live (friend changes are also announced on the inbox channel).
  let lastSocial = Date.now();
  const socialTimer = setInterval(() => {
    if (!service.currentUserId() || (realtimeLive && Date.now() - lastSocial < 60_000 - 1_000)) return;
    lastSocial = Date.now();
    void service.refreshSocial();
  }, 20_000);
  // Traffic per minute in the main log, for measuring (ORQ_TRAFFIC_LOG=1).
  const stopTrafficLog = process.env.ORQ_TRAFFIC_LOG === "1" ? logTrafficEvery() : () => undefined;
  app.on("before-quit", () => {
    clearInterval(socialTimer);
    clearInterval(tokenTimer);
    clearInterval(briefsTimer);
    stopTrafficLog();
    stopFriendTicks();
    activity.stop();
    // Closing the connection tells teammates right away that this session is gone.
    hub?.stop();
    live?.stop();
    // Release what this app holds; anything not released in time expires by itself.
    void coordinator.releaseAll();
    void sharedTasks.releaseAll();
  });
  const taskReports = new Map<string, Promise<void>>();
  liveRef = new LiveService({
    context: (id) => service.liveContext(id),
    paused: (id) => service.isIncomingPaused(id),
    git: accessGitRunner(path.join(app.getPath("userData"), "git-no-hooks")),
    onMode: (id, mode) => service.setLiveMode(id, mode),
    notify: (id) => {
      const window = getWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send("live:event", { id });
    },
  });
  const liveView = liveRef;
  ipcMain.handle("live:view", (event, id: unknown, refresh: unknown) => {
    guard(event);
    return liveView.view(String(id), { refresh: refresh !== false });
  });
  ipcMain.handle("live:open-file", (event, id: unknown, rel: unknown) => {
    guard(event);
    return liveView.openFile(String(id), rel);
  });
  ipcMain.handle("live:seen", (event, id: unknown, rel: unknown) => {
    guard(event);
    if (rel === null) liveView.markAllSeen(String(id));
    else liveView.markSeen(String(id), rel);
  });
  ipcMain.handle("live:mode", (event, id: unknown, mode: unknown) => {
    guard(event);
    return liveView.setMode(String(id), mode);
  });
  ipcMain.handle("live:add-note", (event, id: unknown, input: unknown) => {
    guard(event);
    return liveView.addNote(String(id), input);
  });
  ipcMain.handle("live:decide", (event, id: unknown, noteId: unknown, action: unknown) => {
    guard(event);
    return liveView.decide(String(id), noteId, action);
  });
  ipcMain.handle("live:proposed-edit", (event, id: unknown, noteId: unknown) => {
    guard(event);
    return liveView.proposedEdit(String(id), noteId);
  });
  ipcMain.handle("live:publish-preview", (event, id: unknown) => {
    guard(event);
    return liveView.publishPreview(String(id));
  });
  ipcMain.handle("live:publish", (event, id: unknown, approved: unknown, token: unknown, message: unknown) => {
    guard(event);
    return liveView.publish(String(id), approved, token, message);
  });
  app.on("before-quit", () => liveView.stopAll());
  return {
    service,
    orchestration,
    live: liveView,
    liveUrl,
    onChatEvent: (localProjectId, requestId, event) => workPublisher.onChatEvent(localProjectId, requestId, event),
    backend: () => {
      const c = config();
      return c.ok ? { url: c.config.url, publishableKey: c.config.publishableKey } : null;
    },
    beforeStart: async (info, notify) => {
      // Shared projects start from the newest origin/<branch> when that overwrites nothing.
      await service.syncBeforeRun(info.localProjectId);
      let gate = await coordinator.beforeStart(info, notify);
      // Phase 5: the run's shared tasks are claimed (in dependency order, all or none) once its files are
      // reserved. Every write then needs both: the task's claim and the path lease.
      if (gate.kind === "granted") {
        const lease = gate.guard;
        const claimed = await sharedTasks.claimRun(info);
        if (claimed.kind === "claimed") {
          const claims = claimed.claims.withLease(lease);
          gate = { kind: "granted", guard: { authorize: (paths: string[], taskId?: string) => claims.authorize(paths, taskId), release: async () => { await claims.release(); await lease.release(); } } };
        } else if (claimed.kind !== "solo") {
          await lease.release();
          gate = claimed.kind === "refused" ? { kind: "conflict", conflicts: claimed.conflicts, message: claimed.message } : { kind: "unavailable", message: claimed.message };
        }
      }
      if (gate.kind === "granted") registry.markStarted(info.runId);
      if (gate.kind === "conflict" || gate.kind === "unavailable") {
        // The blocked Manager's tasks show as waiting in the register, and the start shows in the
        // activity feed (Live Sync phase 2) for the teammates whose files it waits for.
        if (gate.kind === "conflict") void registry.setStatusFor(info.localProjectId, info.runId, "waiting");
        try {
          workPublisher.coordinationBlocked({ runId: info.runId, localProjectId: info.localProjectId, title: info.plan.goal });
        } catch {
          /* live status never affects the start */
        }
      }
      return gate;
    },
    cancelStart: (runId) => coordinator.cancelStart(runId),
    onRunEvent: async (info, event) => {
      // The runner has stopped writing when it reports the run finished: record the outcome in the
      // register, then release the reservation (whatever is still active ends with the release).
      if (event.type === "run-finished") {
        const outcome = event.status === "done" ? "done" : event.status === "stopped" || event.status === "paused" ? "stopped" : "failed";
        void registry.setStatusFor(info.localProjectId, info.runId, outcome).finally(() => coordinator.onRunFinished(info.runId));
        const pending = taskReports.get(info.runId);
        taskReports.delete(info.runId);
        void (pending ?? Promise.resolve()).finally(() => sharedTasks.onRunFinished(info.runId));
      }
      // A task done finishes its shared-task claim at once, so teammates' tasks that need it may start.
      if (event.type === "task" && ["working", "done", "failed", "blocked", "unverified"].includes(event.status)) {
        const task = info.plan.tasks.find(({ id }) => id === event.taskId);
        const areas = task ? [
          ...task.requires?.map((capability) => "capability:" + capability) ?? [],
          ...(task.sharedPlaybookVersion ? ["playbook:v" + task.sharedPlaybookVersion] : []),
        ] : undefined;
        const queued = (taskReports.get(info.runId) ?? Promise.resolve()).then(() => sharedTasks.onTask(info.runId, event.taskId, event.status, {
          ...(event.agentName ? { agentName: event.agentName } : {}), ...(event.agentRole ? { agentRole: event.agentRole } : {}),
          ...(areas ? { areas } : {}), blocker: event.reason?.kind ? event.reason.kind.replace(/_/g, " ") : null,
        })).catch(() => undefined);
        taskReports.set(info.runId, queued);
      }
      // Live Sync phase 2: agent status and activity for teammates (never output: see team-service.ts).
      try {
        workPublisher.onRunEvent(info, event);
        workLog.onRunEvent(info, event);
      } catch {
        /* live status never affects the run */
      }
      await publisher.onRunEvent(info, event);
    },
  };
}
