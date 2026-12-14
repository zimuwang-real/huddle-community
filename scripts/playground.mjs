// Local application and persistent PostgreSQL on loopback. Stop with Ctrl+C.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import postgres from "postgres";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOME = join(REPO, "local", "playground");
const CONTAINER = "huddle-community-pg";
const VOLUME = "huddle-community-data";
const DB_PORT = 55440;
const DB_NAME = "huddle_playground";
const ADMIN_URL = `postgresql://postgres:postgres@127.0.0.1:${DB_PORT}/postgres`;
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${DB_PORT}/${DB_NAME}`;
const say = (s) => console.log(`[playground] ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd, args, opts = {}) => (execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }) ?? "").trim();
const ok = (cmd, args) => spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };

let cleanup = () => {};
try { await start(); } catch (e) { console.error(`[playground] ${e.stderr ? String(e.stderr).trim().split("\n").slice(-15).join("\n") : e.message}`); cleanup(); process.exit(1); }

async function start() {
  const port = Number(arg("--port", 3100));
  const dev = process.argv.includes("--dev");
  mkdirSync(HOME, { recursive: true, mode: 0o700 });

  let startedDocker = false;
  let ownsDatabase = false;
  if (!ok("docker", ["info"])) {
    if (process.platform !== "darwin") throw new Error("Start Docker, then run npm run playground again.");
    say("starting Docker Desktop");
    spawnSync("open", ["-a", "Docker"]);
    startedDocker = true;
    for (let i = 0; i < 90 && !ok("docker", ["info"]); i++) await sleep(2000);
    if (!ok("docker", ["info"])) throw new Error("Docker Desktop didn't start");
  }
  let server = null;
  let stopping = false;
  const stop = (code = 0) => {
    if (stopping) return;
    stopping = true;
    say("stopping");
    if (server) { try { process.kill(-server.pid, "SIGTERM"); } catch { /* gone */ } }
    if (ownsDatabase) try { sh("docker", ["stop", CONTAINER]); } catch { /* not running */ }
    if (startedDocker) spawnSync("osascript", ["-e", 'quit app "Docker"']);
    say("stopped; the database is kept for next time (--reset empties it)");
    process.exit(code);
  };
  cleanup = () => stop(1);
  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));

  if (!sh("docker", ["ps", "--filter", `name=^${CONTAINER}$`, "--format", "{{.Names}}"])) {
    say("starting the database");
    sh("docker", ["run", "-d", "--rm", "--name", CONTAINER, "-e", "POSTGRES_PASSWORD=postgres", "-p", `127.0.0.1:${DB_PORT}:5432`,
      "-v", `${VOLUME}:/var/lib/postgresql/data`, "postgres:17"]);
    ownsDatabase = true;
  } else throw new Error("The playground database is already running. Close the other playground first.");
  for (let i = 0; i < 60 && !ok("docker", ["exec", CONTAINER, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]); i++) await sleep(1000);
  await sleep(500);

  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  if (process.argv.includes("--reset")) {
    say("emptying the database");
    await admin.unsafe(`drop database if exists ${DB_NAME} with (force)`);
  }
  if (!(await admin`select 1 from pg_database where datname = ${DB_NAME}`).length) await admin.unsafe(`create database ${DB_NAME}`);
  await admin.end();
  const { migrate } = await import(pathToFileURL(join(REPO, "scripts", "migrate.mjs")).href);
  const quiet = console.log;
  console.log = () => {};
  let applied;
  try { ({ applied } = await migrate(DB_URL, { bootstrap: true })); } finally { console.log = quiet; }
  say(applied.length ? `database ready (applied ${applied.length} migrations)` : "database ready (up to date)");


  const env = {
    ...process.env, SITE_URL: `http://localhost:${port}`, DATABASE_URL: DB_URL, HUDDLE_TEST_MODE: "1",
    HUDDLE_FAKE_GOOGLE_DIR: join(HOME, "fake-google"),
    // Shared files (migration 0019) are kept here, as the live site keeps them in Supabase Storage.
    HUDDLE_FILES_DIR: join(HOME, "files"),
    // Nothing listens here: test mode doesn't use Supabase.
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9", NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-mode",
  };
  delete env.VERCEL;
  mkdirSync(env.HUDDLE_FAKE_GOOGLE_DIR, { recursive: true });
  const next = join(REPO, "node_modules", ".bin", "next");
  if (!dev) {
    say("building (a minute or two; --dev skips this)");
    sh("npm", ["run", "build"], { cwd: REPO, env, maxBuffer: 64 * 1024 * 1024 });
  }
  server = spawn(next, [dev ? "dev" : "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: REPO, stdio: "ignore", detached: true, env: { ...env, ...(dev ? {} : { NODE_ENV: "production" }) },
  });
  server.on("exit", (code) => { if (!stopping) { say(`the site stopped (exit ${code})`); stop(1); } });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`http://localhost:${port}/login`)).ok) break; } catch { /* starting */ }
    await sleep(1000);
  }
  say(`Open http://localhost:${port} in two browser profiles to work as teammates. Press Ctrl+C to stop.`);
}
