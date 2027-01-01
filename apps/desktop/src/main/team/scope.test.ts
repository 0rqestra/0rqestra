import { describe, expect, it } from "vitest";
import { COMPACT_PLAN_RULES, PLAN_RULES } from "../providers/history";
import { parsePlan } from "./plan";
import { PLANNER_RULES } from "./planner";
import { askedFor, scopeGroups, scopeReplanText, unaskedFeatures, type ScopeTask } from "./scope";

// The racing request that came back with a WebSocket server, identities and lobbies nobody asked for.
const RACING = "Bygg ett riktigt snyggt och avancerat 3D-racingspel med realistisk bilfysik, kuperad natur, flera racingbanor, datorstyrda motståndare och en professionell huvudmeny.";

const task = (id: string, title: string, goal: string, deliverables: string[] = []): ScopeTask => ({ id, title, goal, deliverables });
const categories = (tasks: ScopeTask[], request: string, existing = "") => unaskedFeatures({ tasks }, request, existing).map((f) => `${f.taskId}:${f.category}`);

describe("the scope check", () => {
  it("finds the multiplayer, server and identity tasks in the racing plan, and nothing in the work that was asked for", () => {
    const plan = parsePlan({ goal: "3D racing game", tasks: [
      { id: "t1", title: "3D scene and hilly terrain", role: "Developer", goal: "A three.js scene with hills, trees and sky; three tracks on the terrain.", dependsOn: [], deliverables: ["game/index.html", "game/terrain.js"] },
      { id: "t2", title: "Car physics", role: "Developer", goal: "Realistic car physics: grip, weight transfer, suspension on the hills. Engine sound with the Web Audio API.", dependsOn: [], deliverables: ["game/physics.js"] },
      { id: "t3", title: "AI opponents", role: "Developer", goal: "Computer-controlled opponents that follow a racing line and overtake.", dependsOn: ["t2"], deliverables: ["game/ai.js"] },
      { id: "t4", title: "Main menu", role: "Developer", goal: "A professional main menu with track selection, settings and a leaderboard stored in localStorage.", dependsOn: [], deliverables: ["game/menu.js"] },
      { id: "t5", title: "Realtime server", role: "Developer", goal: "A Node WebSocket server with player identities and lobbies that syncs race state.", dependsOn: [], deliverables: ["server/index.js"] },
      { id: "t6", title: "Multiplayer loop", role: "Developer", goal: "Join a lobby, start an online race and show the other players' cars.", dependsOn: ["t5"], deliverables: ["game/net.js"] },
    ] }, ["Developer"]);
    const findings = unaskedFeatures(plan, RACING);
    expect(findings.map((f) => `${f.taskId}:${f.category}`)).toEqual(["t5:multiplayer", "t5:accounts", "t5:server", "t6:multiplayer"]);
    expect(findings.find((f) => f.taskId === "t5" && f.category === "multiplayer")?.words).toEqual(expect.arrayContaining(["websocket", "lobbies"]));
    expect(scopeGroups(findings).map((g) => [g.label, g.tasks.map((t) => t.id)])).toEqual([
      ["Multiplayer or online play", ["t5", "t6"]], ["Sign-in and user accounts", ["t5"]], ["A backend server or API", ["t5"]],
    ]);
  });

  it("lets a category through when the user's own words ask for it, in English or Swedish", () => {
    const lobby = [task("t1", "Lobby server", "A WebSocket server where players meet in lobbies.", ["server.js"])];
    expect(categories(lobby, "A racing game I can play online with my friends")).toEqual([]);
    expect(categories(lobby, "Ett racingspel med flerspelarläge")).toEqual([]);
    expect(categories(lobby, "Ett racingspel")).toEqual(["t1:multiplayer", "t1:server"]);
    // Multiplayer needs a server: asking for one allows the other.
    expect(askedFor("a multiplayer quiz").has("server")).toBe(true);
    const login = [task("t1", "Sign-in", "Members log in with a password.", ["login.html"])];
    expect(categories(login, "En bokningssida där medlemmar loggar in")).toEqual([]);
    expect(categories(login, "A booking page for my padel club")).toEqual(["t1:accounts"]);
  });

  it("does not count a feature the user ruled out, or one a task only says it leaves out", () => {
    const lobby = [task("t1", "Online mode", "Play online against others.")];
    expect(categories(lobby, "A chess game, no online play")).toEqual(["t1:multiplayer"]);
    expect(categories(lobby, "Ett schackspel utan onlineläge")).toEqual(["t1:multiplayer"]);
    expect(categories(lobby, "I don't want multiplayer, just a good single-player game")).toEqual(["t1:multiplayer"]);
    const page = [task("t1", "Build the page", "A plain index.html that works without a server or database; no accounts, progress in localStorage.", ["index.html"])];
    expect(categories(page, "A workout log")).toEqual([]);
  });

  it("leaves ordinary work alone: menus, AI opponents, local storage, browser APIs, a car's dashboard and 3D translations", () => {
    const ordinary = [
      task("t1", "Main menu", "A main menu with play, settings and credits; the best lap per track in a leaderboard saved to localStorage.", ["menu.js"]),
      task("t2", "AI drivers", "Opponents controlled by the computer that brake for corners.", ["ai.js"]),
      task("t3", "Cockpit view", "A dashboard with speedometer and rev counter in the car, camera tracking and lap time tracking.", ["hud.js"]),
      task("t4", "Sound and input", "Engine sound with the Web Audio API and steering with the Gamepad API.", ["input.js"]),
      task("t5", "Scene graph", "Apply the rotation and translation of each wheel every frame; toast notifications for a new record.", ["scene.js"]),
      task("t6", "Preview", "Run it from a local dev server and express the speed with motion blur.", ["vite.config.js"]),
    ];
    expect(categories(ordinary, RACING)).toEqual([]);
  });

  it("finds each generic category in task titles, goals and file names", () => {
    const tasks = [
      task("t1", "Checkout", "Pay with Stripe.", ["checkout.js"]),
      task("t2", "Data", "Store the scores.", ["db/schema.sql"]),
      task("t3", "Admin page", "Edit the products.", ["admin.html"]),
      task("t4", "Insights", "Add Google Analytics and a cookie banner.", []),
      task("t5", "Reminders", "Send push notifications before each session.", []),
      task("t6", "Languages", "Add a language switcher with English and Swedish UI translations.", ["i18n/en.json"]),
      task("t7", "API", "A REST API with Express.js endpoints for the list.", ["api/routes.js"]),
    ];
    expect(categories(tasks, "A page that lists my favourite films")).toEqual([
      "t1:payments", "t2:database", "t3:admin", "t4:analytics", "t5:notifications", "t6:translations", "t7:server",
    ]);
  });

  it("does not count what the project already has, so a fix in an existing server is not new scope", () => {
    const fix = [task("t1", "Fix the score sync", "Change the WebSocket server so scores are sent once.", ["server.js"])];
    expect(categories(fix, "The score is counted twice, fix it")).toEqual(["t1:multiplayer", "t1:server"]);
    expect(categories(fix, "The score is counted twice, fix it", "Realtime server: server.js")).toEqual([]);
  });

  it("asks the Manager to plan again without them, naming the tasks and keeping what the rest needs", () => {
    const text = scopeReplanText(unaskedFeatures({ tasks: [task("t5", "Realtime server", "A WebSocket server with lobbies.")] }, RACING));
    expect(text).toContain("- Multiplayer or online play: t5 “Realtime server”");
    expect(text).toMatch(/notAsked/);
    expect(text).toMatch(/Keep every other task/);
    expect(text).toMatch(/quote those words/);
  });
});

describe("the plan rules on scope", () => {
  it("tell the Manager and the Planner to build what was asked, and to put tempting extras in notAsked", () => {
    for (const rules of [COMPACT_PLAN_RULES, PLANNER_RULES]) {
      expect(rules).toMatch(/Scope: build only what the user asked for and what it needs to work well/);
      expect(rules).toMatch(/only when the user's own words ask for them; otherwise they go in the brief's "notAsked"\./);
    }
    // The older plan format has no brief, so the rule ends without it there.
    expect(PLAN_RULES).toMatch(/Scope: build only what the user asked for/);
    expect(PLAN_RULES).toMatch(/only when the user's own words ask for them\./);
    expect(PLAN_RULES).not.toMatch(/notAsked/);
  });
});
