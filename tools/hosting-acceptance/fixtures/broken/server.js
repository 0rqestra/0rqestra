/* eslint-disable @typescript-eslint/no-require-imports -- a plain script, run by node as it is, with no build and nothing to install */
// Never reached: its build fails on purpose, so the version before it must keep running.
require("node:http").createServer((_req, res) => res.end("broken")).listen(Number(process.env.PORT) || 3000, "0.0.0.0");
