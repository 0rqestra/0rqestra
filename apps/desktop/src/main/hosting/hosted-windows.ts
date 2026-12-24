// Hosted projects seen inside Orqestra: each in a window of its own, for the project's members only (docs/hosting-plan.md, section 10).
//
// The page is the project's own code, often made by another member's agents, so its window is a browser's and nothing more: it has no preload
// and no way to the app, and it loads nothing from this computer or the network it is on (hostedPageMayLoad). What it saves is kept for each person and
// project.

import { createHash } from "node:crypto";
import type { Duplex } from "node:stream";
import { BrowserWindow, session, type WebContents } from "electron";
import { hostedPageMayLoad, hostedPermission, isDevToolsShortcut, SECURE_WEB_PREFERENCES } from "../security";
import { openDoor } from "./door";
import { HostedConnection, type HostedConnectionOptions } from "./hosted-connection";

export interface HostedWindowsOptions extends HostedConnectionOptions {
  userId: () => string | null;
  icon?: string;
  // How often to look whether the same person is still signed in.
  watchMs?: number;
}

const MAX_PLAYERS = 8;

export class HostedWindows {
  private connection: { user: string; to: HostedConnection } | null = null;
  private readonly windows = new Map<string, Promise<BrowserWindow>>();
  private readonly origins = new WeakMap<WebContents, string>();

  constructor(private readonly o: HostedWindowsOptions) {}

  // Shows a project (`owner`: whose hosting it is), in the window it already has or in a new one. `another` opens one more
  // player for testing multiplayer: the first free number, with cookies and saved data of its own (and the same again next
  // time, so a player can leave and come back). To the hosting it is still the signed-in person.
  async show(owner: string, project: string, name: string, another = false): Promise<void> {
    const user = this.o.userId();
    if (!user) throw new Error("Sign in to use hosting.");
    const first = `${user}/${owner}/${project}`;
    let id = first;
    let title = name;
    if (another) {
      let player = 2;
      while (this.windows.has(`${first}#${player}`)) player++;
      if (player > MAX_PLAYERS) throw new Error(`At most ${MAX_PLAYERS} players can be open at once.`);
      id = `${first}#${player}`;
      title = `${name} (player ${player})`;
    }
    let made = this.windows.get(id);
    if (!made) {
      made = this.make(id, user, title, owner, project);
      this.windows.set(id, made);
      made.catch(() => this.forget(id));
    }
    const window = await made;
    if (window.isMinimized()) window.restore();
    window.focus();
  }

  // For main.ts, which lets no page go anywhere: whether one of these windows may, or null when it is another page.
  mayGo(contents: WebContents, url: string, mainFrame: boolean): boolean | null {
    const origin = this.origins.get(contents);
    return origin === undefined ? null : hostedPageMayLoad(url, origin, mainFrame);
  }

  closeAll(): void {
    for (const made of this.windows.values()) made.then((window) => window.destroy(), () => undefined);
  }

  private forget(id: string): void {
    this.windows.delete(id);
    if (this.windows.size === 0) this.connection?.to.close();
  }

  // All windows share the connection of the person who is signed in. Another person gets a new one, and the first one's windows get none.
  private async reach(user: string, owner: string, project: string): Promise<Duplex> {
    if (this.o.userId() !== user) throw new Error("not_signed_in");
    if (this.connection?.user !== user) {
      this.connection?.to.close();
      this.connection = { user, to: new HostedConnection(this.o) };
    }
    return this.connection.to.open(owner, project);
  }

  private async make(id: string, user: string, name: string, owner: string, project: string): Promise<BrowserWindow> {
    const door = await openDoor(id, () => this.reach(user, owner, project));
    try {
      const { origin, key } = door;
      const ses = session.fromPartition(`persist:hosted-${createHash("sha256").update(id).digest("hex").slice(0, 32)}`);
      ses.webRequest.onBeforeRequest((d, done) => done({ cancel: !hostedPageMayLoad(d.url, origin, d.resourceType === "mainFrame") }));
      ses.setPermissionRequestHandler((_page, permission, done, d) => done(hostedPermission(permission, d.requestingUrl, origin)));
      ses.setPermissionCheckHandler((_page, permission, from) => hostedPermission(permission, from, origin));
      await ses.cookies.set({ url: origin, name: key.name, value: key.value, httpOnly: true, sameSite: "strict" });

      const window = new BrowserWindow({ width: 1280, height: 800, title: name, ...(this.o.icon ? { icon: this.o.icon } : {}), webPreferences: { ...SECURE_WEB_PREFERENCES, session: ses, safeDialogs: true } });
      const page = window.webContents;
      this.origins.set(page, origin);
      // The title says which project this is, whatever the page would like to be called, and the page cannot hold its window open.
      window.on("page-title-updated", (event) => event.preventDefault());
      page.on("will-prevent-unload", (event) => event.preventDefault());
      // A link to another page of the project opens here. There is no window for anything else.
      page.setWindowOpenHandler(({ url }) => {
        if (hostedPageMayLoad(url, origin, true)) page.loadURL(url).catch(() => undefined);
        return { action: "deny" };
      });
      page.on("before-input-event", (event, input) => {
        const reload = input.type === "keyDown" && (input.key === "F5" || ((input.control || input.meta) && input.key.toLowerCase() === "r"));
        if (!reload && !isDevToolsShortcut(input)) return;
        event.preventDefault();
        if (reload) page.reload();
        else page.toggleDevTools();
      });
      const watch = setInterval(() => {
        if (this.o.userId() !== user) window.destroy();
      }, this.o.watchMs ?? 1_000);
      window.on("closed", () => {
        clearInterval(watch);
        door.close();
        this.forget(id);
      });
      page.loadURL(`${origin}/`).catch(() => undefined);
      return window;
    } catch (error) {
      door.close();
      throw error;
    }
  }
}
