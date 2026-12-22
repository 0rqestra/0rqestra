/* eslint-disable @typescript-eslint/no-require-imports -- a plain script, run by node as it is, with no build and nothing to install */
// A small front end and back end with nothing to install: a page, a JSON API, and a session cookie of its own.
const http = require("node:http");
const todos = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/api/todos" && req.method === "GET") {
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({ todos, cookie: req.headers.cookie ?? null, forwardedHost: req.headers["x-forwarded-host"] ?? null, forwardedProto: req.headers["x-forwarded-proto"] ?? null }));
  }
  if (url.pathname === "/api/todos" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      todos.push(String(JSON.parse(body || "{}").text ?? "").slice(0, 100));
      res.statusCode = 201;
      res.end(JSON.stringify({ count: todos.length }));
    });
    return;
  }
  if (url.pathname === "/login") {
    // The project's own sign-in: a cookie of its own, and an attempt to widen it to the whole domain, which the gateway removes.
    res.setHeader("set-cookie", ["sid=abc123; Path=/; HttpOnly; Domain=.sites.test", "theme=dark; Path=/"]);
    return res.end("signed in");
  }
  res.setHeader("content-type", "text/html");
  res.end("<!doctype html><title>Todos</title><h1>Todos</h1><script>fetch('/api/todos').then(r=>r.json()).then(d=>document.title='Todos ('+d.todos.length+')')</script>");
});
server.listen(Number(process.env.PORT) || 3000, process.env.HOST || "0.0.0.0", () => console.log(`listening ${server.address().port}`));
