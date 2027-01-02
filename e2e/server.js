// Startet `wrangler dev` mit einer frischen lokalen D1 und einem Wegwerf-Passwort. Braucht kein Cloudflare-Konto.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const WRANGLER = "wrangler@4.177.0";
const freePort = () => new Promise((res) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => res(port)); }); });

export async function startServer() {
  const dir = mkdtempSync(join(tmpdir(), "nashcalc-e2e-"));
  const password = randomBytes(24).toString("hex");
  const [port, inspector] = [await freePort(), await freePort()];
  const child = spawn("npx", ["--yes", WRANGLER, "dev", "--port", port, "--inspector-port", inspector, "--persist-to", dir, "--var", `LOGIN_PASSWORD:${password}`],
    { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" }, detached: true });
  let log = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { log += d; });
  const stop = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* schon beendet */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); };
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 240; i++) {
    try { if ((await fetch(`${base}/login`)).status === 200) return { base, password, inspector, pid: child.pid, stop, log: () => log }; } catch { /* startet noch */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  stop();
  throw new Error(`wrangler dev startet nicht:\n${log}`);
}
