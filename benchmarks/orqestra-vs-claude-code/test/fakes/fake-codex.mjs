// A fake `codex exec --json` for the suite's tests: reads the prompt on stdin, writes a deliberately blank game into
// the -C folder and prints Codex's JSON events. Never a real model.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
let prompt = "";
process.stdin.on("data", (d) => { prompt += d; });
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const dir = args[args.indexOf("-C") + 1];
  const say = (e) => console.log(JSON.stringify(e));
  say({ type: "thread.started", thread_id: "t1" });
  say({ type: "turn.started" });
  fs.copyFileSync(path.join(here, "..", "fixtures", "game-blank", "index.html"), path.join(dir, "index.html"));
  fs.writeFileSync(path.join(dir, "args.json"), JSON.stringify({ args, prompt }));
  say({ type: "item.completed", item: { id: "i1", type: "file_change", changes: [{ path: "index.html", kind: "add" }] } });
  say({ type: "item.completed", item: { id: "i2", type: "agent_message", text: "Built it." } });
  say({ type: "turn.completed", usage: { input_tokens: 20000, cached_input_tokens: 15000, output_tokens: 3000 } });
});
