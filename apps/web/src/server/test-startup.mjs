// Test-only readiness helper. Never include raw child output or inherited configuration in failures.
const codes = new Set(['EADDRINUSE', 'EACCES', 'EPERM', 'ENOENT', 'ERR_MODULE_NOT_FOUND']);
const allowedCode = value => codes.has(value) ? value : null;

export function waitForWebPort(child, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    let output = '', diagnostic = '';
    const finish = (error, port) => {
      clearTimeout(timer);
      child.stdout.off('data', stdout);
      child.stderr.off('data', stderr);
      child.off('error', failed);
      child.off('exit', exited);
      child.stdout.resume();
      child.stderr.resume();
      if (error) reject(error); else resolve(port);
    };
    const stdout = data => {
      output = (output + data).slice(-4096);
      const ready = /Orqestra web: http:\/\/localhost:(\d+)/.exec(output);
      const port = Number(ready?.[1]);
      if (Number.isInteger(port) && port > 0 && port <= 65535) finish(null, port);
    };
    const stderr = data => { diagnostic = (diagnostic + data).slice(-4096); };
    const failed = error => finish(new Error(`server spawn failed: ${allowedCode(error.code) || 'unknown'}`));
    const exited = code => {
      const cause = diagnostic.match(/\b[A-Z][A-Z_]+\b/g)?.map(allowedCode).find(Boolean);
      finish(new Error(`server exited ${Number.isInteger(code) ? code : 'unknown'}${cause ? ` (${cause})` : ''}`));
    };
    const timer = setTimeout(() => { child.kill(); finish(new Error('server startup timed out')); }, timeoutMs);
    child.stdout.on('data', stdout);
    child.stderr.on('data', stderr);
    child.once('error', failed);
    child.once('exit', exited);
  });
}
