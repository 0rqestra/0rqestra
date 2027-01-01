// Fake `claude` for offline tests of the chat adapter. It never contacts a provider.
// FAKE_AUTH: subscription (default) | apikey | signed-out.  FAKE_MODE: stream | no-deltas | error |
// crash | slow | stubborn | stall | stall-fake-tool | signs | think-long | tool-wait | hang (FAKE_THINK_MS: how long
// think-long thinks and tool-wait's tool runs).  FAKE_REPLIES: file with a JSON list of replies, used in turn instead of
// "Hej där!" (for trying the window by hand); FAKE_DELAY_MS: wait before the reply starts.  FAKE_NO_EFFORT=1: --help
// leaves out --effort, as older versions do.  FAKE_LOG: file that receives the arguments, the prompt, and whether an
// API key reached the process.
import fs from "node:fs";
import readline from "node:readline";

const args = process.argv.slice(2);
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const log = (data) => { if (process.env.FAKE_LOG) fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify(data)); };

if (args.includes("--version")) {
  console.log("9.9.9 (Claude Code)");
} else if (args.includes("--help")) {
  console.log(`Usage: claude [options] [command] [prompt]\n${process.env.FAKE_NO_EFFORT === "1" ? "" : "  --effort <level>  Effort level for the current session\n"}  --model <model>  Model for the current session`);
} else if (args[0] === "auth" && args[1] === "status") {
  const auth = process.env.FAKE_AUTH ?? "subscription";
  console.log(JSON.stringify(auth === "signed-out" ? { loggedIn: false, authMethod: "none" }
    : { loggedIn: true, authMethod: auth === "apikey" ? "apiKey" : "claude.ai", apiProvider: "firstParty", subscriptionType: auth === "apikey" ? null : "max" }));
} else {
  const mode = process.env.FAKE_MODE ?? "stream";
  const lines = readline.createInterface({ input: process.stdin });
  let timer = null;
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    if (message.type === "control_request" && message.request?.subtype === "interrupt") {
      if (mode === "stubborn") return;
      clearInterval(timer);
      emit({ type: "control_response", response: { request_id: message.request_id, subtype: "success" } });
      emit({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 1 });
      process.exit(0);
    }
    if (message.type !== "user") return;
    log({ args, prompt: message.message.content, apiKeyReached: "ANTHROPIC_API_KEY" in process.env, openaiKeyReached: "OPENAI_API_KEY" in process.env,
      envSeen: { GH_TOKEN: "GH_TOKEN" in process.env, STRIPE_SECRET_KEY: "STRIPE_SECRET_KEY" in process.env, DATABASE_URL: "DATABASE_URL" in process.env, credentialHelper: process.env.GIT_CONFIG_VALUE_0 ?? null, cwd: process.cwd() } });
    emit({ type: "system", subtype: "init", model: "claude-test-model", tools: [] });
    const delta = (text) => emit({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
    if (mode === "stream") {
      // The usage windows, as newer versions send them, then the limiting one as older versions do.
      emit({ type: "rate_limit_event", rate_limit_info: { status: "allowed", windows: { five_hour: { utilization: 0.28, resetsAt: 1795050000 }, seven_day: { utilization: 0.4, resetsAt: 1795500000 } } } });
      emit({ type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.31, resetsAt: 1795050000 } });
      const finish = (text) => {
        emit({ type: "assistant", message: { content: [{ type: "text", text }] } });
        emit({ type: "result", subtype: "success", is_error: false, result: text, modelUsage: { m: { inputTokens: 12, outputTokens: 3 } } });
        process.exit(0);
      };
      if (process.env.FAKE_REPLIES) {
        const replies = JSON.parse(fs.readFileSync(process.env.FAKE_REPLIES, "utf8"));
        const counter = `${process.env.FAKE_REPLIES}.count`;
        const n = fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) : 0;
        fs.writeFileSync(counter, String(n + 1));
        const text = replies[Math.min(n, replies.length - 1)];
        const chunks = text.match(/[\s\S]{1,24}/g) ?? [];
        setTimeout(() => {
          let i = 0;
          const tick = setInterval(() => {
            if (i < chunks.length) delta(chunks[i++]);
            else { clearInterval(tick); finish(text); }
          }, 60);
        }, Number(process.env.FAKE_DELAY_MS ?? 0));
        return;
      }
      delta("Hej");
      delta(" där!");
      finish("Hej där!");
    } else if (mode === "tool-use") {
      // A model that asks for a tool anyway (the strict Manager role must end the reply here).
      emit({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "secret.ts" } }] } });
      setTimeout(() => { emit({ type: "assistant", message: { content: [{ type: "text", text: "I read it." }] } }); emit({ type: "result", subtype: "success", is_error: false, result: "I read it." }); process.exit(0); }, 300);
    } else if (mode === "no-deltas") {
      emit({ type: "assistant", message: { content: [{ type: "text", text: "Full answer" }] } });
      emit({ type: "result", subtype: "success", is_error: false, result: "Full answer" });
      process.exit(0);
    } else if (mode === "error") {
      emit({ type: "result", subtype: "success", is_error: true, result: "Claude AI usage limit reached" });
      process.exit(1);
    } else if (mode === "stall-fake-tool") {
      // Like Claude Code without tools wanting to open a file: the same tool call as text, forever.
      delta("Let me look. ");
      timer = setInterval(() => delta('<invoke name="Bash">cat sources.md</invoke> '), 20);
    } else if (mode === "signs") {
      // Every kind of sign of life before the answer: thinking, tool input, and whole thinking and tool blocks.
      const block = (delta) => emit({ type: "stream_event", event: { type: "content_block_delta", delta } });
      block({ type: "thinking_delta", thinking: "Hmm" });
      block({ type: "signature_delta", signature: "x" });
      block({ type: "input_json_delta", partial_json: "{" });
      emit({ type: "assistant", message: { content: [{ type: "thinking", thinking: "Hmm" }] } });
      emit({ type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query: "x" } }] } });
      emit({ type: "user", message: { content: [{ type: "tool_result", content: "found" }] } });
      delta("Done");
      emit({ type: "result", subtype: "success", is_error: false, result: "Done" });
      process.exit(0);
    } else if (mode === "think-long") {
      // Thinks for a long while (a thinking piece every 30 ms), then answers.
      const until = Date.now() + Number(process.env.FAKE_THINK_MS ?? 600);
      timer = setInterval(() => {
        if (Date.now() < until) return emit({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "." } } });
        clearInterval(timer);
        delta("Thought it through");
        emit({ type: "result", subtype: "success", is_error: false, result: "Thought it through" });
        process.exit(0);
      }, 30);
    } else if (mode === "tool-wait") {
      // Working directly: writes, starts a command that runs silently for a while, then answers with its result.
      delta("Running the tests. ");
      emit({ type: "assistant", message: { content: [{ type: "text", text: "Running the tests. " }, { type: "tool_use", name: "Bash", input: { command: "npm test" } }] } });
      setTimeout(() => {
        emit({ type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } });
        delta("All green.");
        emit({ type: "result", subtype: "success", is_error: false, result: "All green." });
        process.exit(0);
      }, Number(process.env.FAKE_THINK_MS ?? 600));
    } else if (mode === "hang") {
      // Started, then nothing at all.
    } else if (mode === "stall") {
      delta("Starting the answer");
    } else if (mode === "crash") {
      process.stderr.write("boom\n");
      process.exit(3);
    } else {
      let n = 0;
      timer = setInterval(() => delta(`${++n} `), 20);
    }
  });
}
