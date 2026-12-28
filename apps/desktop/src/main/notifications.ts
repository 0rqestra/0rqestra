import fs from "node:fs";
import path from "node:path";
import type { ChatEvent } from "./providers/types";

export interface NotificationSettings { replies: boolean; supported: boolean }
// What a notification says (notifications-ipc.ts): a reply is ready, a team is done or could not finish, or the team
// or an agent waits for the person. Never what was written.
export type NoticeKind = "reply" | "team-done" | "team-failed" | "team-question" | "permission";
export interface NotificationHost {
  supported(): boolean;
  focused(): boolean;
  show(kind: NoticeKind): void;
}

// Inställningen hör till datorn. Meddelandetext skickas aldrig till operativsystemets notiser.
export class ReplyNotifications {
  private replies = true;
  constructor(private readonly file: string, private readonly host: NotificationHost) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8")) as { replies?: unknown };
      if (typeof saved.replies === "boolean") this.replies = saved.replies;
    } catch { /* Första starten använder standardinställningen. */ }
  }

  settings(): NotificationSettings { return { replies: this.replies, supported: this.host.supported() }; }

  save(value: unknown): NotificationSettings {
    if (typeof value !== "boolean") throw new Error("Invalid notification setting.");
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ replies: value }), { mode: 0o600 });
      fs.renameSync(temporary, this.file);
    } finally { fs.rmSync(temporary, { force: true }); }
    this.replies = value;
    return this.settings();
  }

  // En observerare per verkligt chattsvar; stopp, fel och dubbla sluthändelser ger inga extra notiser.
  watch(): (event: ChatEvent) => void {
    let ended = false;
    return event => {
      if (ended || !["completed", "cancelled", "failed"].includes(event.type)) return;
      ended = true;
      if (event.type !== "completed" || !event.text.trim()) return;
      this.notice("reply");
    };
  }

  // A team run's events (main.ts observes every run): done, could not finish, or a new question for the person. A
  // run the person stopped says nothing.
  teamEvent(event: { type: string; status?: unknown; fresh?: unknown }): void {
    if (event.type === "run-finished" && event.status === "done") this.notice("team-done");
    else if (event.type === "run-finished" && event.status === "failed") this.notice("team-failed");
    else if (event.type === "question" && event.fresh === true) this.notice("team-question");
  }

  // Only while the person is in another app or tab, and only when they want notifications.
  notice(kind: NoticeKind): void {
    if (!this.replies || !this.host.supported() || this.host.focused()) return;
    try { this.host.show(kind); } catch { /* Ett notisfel får inte förstöra svaret. */ }
  }
}
