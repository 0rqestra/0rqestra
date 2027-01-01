// A fake `claude -p` for the suite's tests: reads the prompt on stdin, writes a small game into its folder and prints
// stream-json lines as Claude Code does. Never a real model.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
let prompt = "";
process.stdin.on("data", (d) => { prompt += d; });
process.stdin.on("end", () => {
  const args = process.argv.slice(2);
  const model = args[args.indexOf("--model") + 1];
  const say = (e) => console.log(JSON.stringify(e));
  say({ type: "system", subtype: "init", model, claude_code_version: "fake-1" });
  fs.copyFileSync(path.join(here, "..", "fixtures", "game-ok", "index.html"), path.join(process.cwd(), "index.html"));
  fs.writeFileSync(path.join(process.cwd(), "args.json"), JSON.stringify({ args, prompt }));
  say({ type: "assistant", message: { id: "m1", usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 500 }, content: [{ type: "tool_use", name: "Write" }] } });
  say({ type: "result", subtype: "success", num_turns: 3, total_cost_usd: 0.5, is_error: false, usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 500 }, result: "Done." });
});
