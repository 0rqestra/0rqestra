import { describe, expect, it } from "vitest";
import { Coalescer, RateGate, requestKey, TrafficMeter } from "./traffic-guard";
import { WorkLogPublisher } from "./work-log";

const clock = (start = 1_000_000) => {
  let t = start;
  const timers: { at: number; fn: () => void }[] = [];
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => { timers.push({ at: t + ms, fn }); return timers.length; },
    advance(ms: number) {
      t += ms;
      for (const x of timers.filter((y) => y.at <= t).sort((a, b) => a.at - b.at)) { timers.splice(timers.indexOf(x), 1); x.fn(); }
    },
  };
};

describe("TrafficMeter", () => {
  it("counts per kind over the last minute and warns once when a kind runs away", () => {
    const c = clock();
    const warnings: string[] = [];
    const m = new TrafficMeter({ now: c.now, limits: { "": 100, "rt:": 10 }, onAbnormal: (k, n) => warnings.push(`${k}:${n}`) });
    for (let i = 0; i < 30; i += 1) { m.note("rt:workspace_changed"); c.advance(100); }
    expect(warnings).toEqual(["rt:workspace_changed:11"]);
    expect(m.abnormal("rt:workspace_changed")).toBe(true);
    c.advance(61_000);
    expect(m.perMinute("rt:workspace_changed")).toBe(0);
    expect(m.totals()["rt:workspace_changed"]).toBe(30);
    for (let i = 0; i < 5; i += 1) m.note("GET /rest/v1/teams");
    expect(m.abnormal("GET /rest/v1/teams")).toBe(false);
  });

  it("names a request by method and path, without query or ids", () => {
    expect(requestKey("post", "/rest/v1/rpc/append_work_event")).toBe("POST /rest/v1/rpc/append_work_event");
    expect(requestKey("GET", "/rest/v1/member_trees?select=x&project_id=in.(1)")).toBe("GET /rest/v1/member_trees");
    expect(requestKey("GET", "/storage/v1/object/ws/0f8fad5b-d9cb-469f-a165-70867728950e/a.txt")).toBe("GET /storage/v1/object/ws/:id/a.txt");
  });
});

describe("Coalescer", () => {
  it("runs the first refresh at once and merges a burst into one more", () => {
    const c = clock();
    const co = new Coalescer({ now: c.now, setTimer: c.setTimer, minMs: 1_000 });
    let runs = 0;
    for (let i = 0; i < 50; i += 1) co.run("message_added|chat|p", () => { runs += 1; });
    expect(runs).toBe(1);
    c.advance(1_000);
    expect(runs).toBe(2);
    c.advance(5_000);
    co.run("message_added|chat|p", () => { runs += 1; });
    expect(runs).toBe(3);
  });

  it("slows a kind that looks abnormal, so a loop through the server trickles instead of spinning", () => {
    const c = clock();
    const meter = new TrafficMeter({ now: c.now, limits: { "rt:": 10 } });
    const co = new Coalescer({ now: c.now, setTimer: c.setTimer, minMs: 1_000, slowMs: 15_000, meter });
    let runs = 0;
    // A loop: every refresh makes the server send the next broadcast.
    const broadcast = () => { meter.note("rt:workspace_changed"); co.run("workspace_changed|workspace|p", () => { runs += 1; c.setTimer(broadcast, 200); }); };
    broadcast();
    c.advance(60_000);
    expect(runs).toBeLessThan(20);
  });
});

describe("RateGate", () => {
  it("lets a bounded number pass a minute and says how long to wait", () => {
    const c = clock();
    const g = new RateGate(3, c.now);
    for (let i = 0; i < 3; i += 1) { expect(g.wait("p")).toBe(0); g.pass("p"); c.advance(1_000); }
    expect(g.wait("p")).toBe(57_000);
    expect(g.wait("other")).toBe(0);
    c.advance(57_000);
    expect(g.wait("p")).toBe(0);
  });
});

describe("work log publisher guard", () => {
  const link = { sharedProjectId: "11111111-1111-4111-8111-111111111111", userId: "22222222-2222-4222-8222-222222222222" };

  it("keeps only the newest waiting workspace version", async () => {
    const sent: number[] = [];
    let release: () => void = () => undefined;
    const p = new WorkLogPublisher({
      linkFor: () => link,
      append: async (_p, _o, _k, info) => { await new Promise<void>((r) => { release = r; }); sent.push(info.version as number); },
    });
    for (let v = 1; v <= 10; v += 1) p.versionReached(link.sharedProjectId, link.userId, v, 1);
    // Version 1 is on its way; 2..9 were replaced by 10.
    expect(p.pending()).toBe(2);
    release();
    await new Promise((r) => setTimeout(r, 0));
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([1, 10]);
  });

  it("sends at most perMinute entries a minute and keeps the rest for later", async () => {
    const c = clock();
    const sent: string[] = [];
    const p = new WorkLogPublisher({ linkFor: () => link, append: async (_p, opId) => { sent.push(opId); }, perMinute: 5, now: c.now, setTimer: c.setTimer });
    for (let v = 0; v < 12; v += 1) {
      p.versionReached(link.sharedProjectId, `u${v}`, 1, 1);
      await new Promise((r) => setTimeout(r, 0));
    }
    // Five sent; of the seven that had to wait only the newest version is kept.
    expect(sent.length).toBe(5);
    expect(p.pending()).toBe(1);
    c.advance(60_000);
    await new Promise((r) => setTimeout(r, 0));
    expect(sent.length).toBe(6);
    expect(p.pending()).toBe(0);
  });
});
