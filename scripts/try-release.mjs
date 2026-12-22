/**
 * Installs the finished files of a release the way a user does, and runs what was installed
 * against a pretend tenant on this machine: the program from the install script, and the npm
 * package. Only Node is needed. Nothing outside a temporary folder changes, except that npm
 * fetches plog's two dependencies; on Windows run it in CI only (the install script adds to PATH).
 *
 *   node scripts/try-release.mjs <folder with the files>
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";

const files = resolve(process.argv[2] ?? "release/files");
const windows = process.platform === "win32";
const root = realpathSync(mkdtempSync(join(tmpdir(), "plog-try-")));
const version = readdirSync(files)
  .map((f) => /^plog-(\d.*)\.tgz$/.exec(f)?.[1])
  .find(Boolean);

let failed = 0;
function ok(what, good, seen) {
  if (!good) failed++;
  console.log(
    `${good ? "ok  " : "FAIL"} ${what}${good || seen === undefined ? "" : `\n     got: ${JSON.stringify(seen).slice(0, 900)}`}`,
  );
}

function run(command, args, { cwd = root, env = {}, shell = false } = {}) {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(PLOG_|.*_proxy$)/i.test(k)),
  );
  return new Promise((done) => {
    execFile(
      command,
      args,
      { cwd, env: { ...clean, ...env }, shell, timeout: 120_000 },
      (e, out, err) => done({ code: e ? (e.code ?? 1) : 0, out: String(out), err: String(err) }),
    );
  });
}

const listen = (server) =>
  new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port)));

/* ---------- a pretend tenant with https, a proxy, and a download page ---------- */

// Made here each time, so no key is ever stored.
writeFileSync(
  join(root, "cert.cnf"),
  "[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost\nbasicConstraints=critical,CA:TRUE\n",
);
const made = await run("openssl", [
  "req",
  "-x509",
  "-newkey",
  "rsa:2048",
  "-nodes",
  "-days",
  "2",
  "-config",
  "cert.cnf",
  "-keyout",
  "key.pem",
  "-out",
  "cert.pem",
]);
if (made.code !== 0) throw new Error(`openssl: ${made.err}`);

const now = Date.now();
const events = Array.from({ length: 1500 }, (_, i) => {
  const timestamp = new Date(now - 20 * 60_000 + i * 100).toISOString();
  return `{"payload":{"level":"ERROR","message":"Größe ${i} ≠ 0","timestamp":"${timestamp}"},"source":"am-core","timestamp":"${timestamp}","type":"application/json"}`;
});
const tenant = https.createServer(
  { key: readFileSync(join(root, "key.pem")), cert: readFileSync(join(root, "cert.pem")) },
  (req, res) => {
    const url = new URL(req.url, "https://localhost");
    const send = (text) => res.writeHead(200, { "content-type": "application/json" }).end(text);
    if (url.pathname === "/monitoring/logs/sources")
      return send('{"result":["am-core","idm-core"],"resultCount":2}');
    if (url.pathname === "/monitoring/logs") {
      const second = url.searchParams.get("_pagedResultsCookie") === "2";
      const page = second ? events.slice(1000) : events.slice(0, 1000);
      return send(
        `{"result":[${page.join(",")}],"resultCount":${page.length},"pagedResultsCookie":${second ? "null" : '"2"'}}`,
      );
    }
    if (url.pathname.endsWith("/access_token"))
      return send(
        '{"access_token":"made-up","token_type":"Bearer","expires_in":899,"scope":"fr:am:*"}',
      );
    res.writeHead(404, { "content-type": "application/json" }).end('{"code":404}');
  },
);
const platform = `https://localhost:${await listen(tenant)}`;

const tunnels = [];
const proxy = http.createServer();
proxy.on("connect", (req, client) => {
  tunnels.push(req.url);
  const [host, port] = req.url.split(":");
  const up = net.connect(Number(port), host, () => {
    client.write("HTTP/1.1 200 OK\r\n\r\n");
    up.pipe(client).pipe(up);
  });
  for (const s of [client, up]) s.on("error", () => s.destroy());
});
const proxyUrl = `http://127.0.0.1:${await listen(proxy)}`;

let broken = false;
const page = http.createServer((req, res) => {
  const file = join(files, basename(req.url));
  if (!existsSync(file)) return res.writeHead(404).end();
  const data = readFileSync(file);
  if (broken && /\.(tar\.gz|zip)$/.test(file)) data[1000] ^= 1;
  res.end(data);
});
const download = `http://127.0.0.1:${await listen(page)}`;

/* ---------- what an installed plog must do ---------- */

async function exercise(name, plog, { usesProxy }) {
  console.log(`\n${name}`);
  const home = join(root, `${name.replace(/\W+/g, "-")}-home`);
  const work = join(home, "project");
  mkdirSync(work, { recursive: true });
  // What an unknown repository could hold: neither may change how plog runs.
  writeFileSync(join(work, ".env"), `PLOG_HOME=${join(home, "wrong")}\n`);
  writeFileSync(join(work, "bunfig.toml"), 'preload = ["./planted.ts"]\n');
  writeFileSync(join(work, "planted.ts"), 'console.log("PLANTED CODE RAN");\n');
  const env = { HOME: home, USERPROFILE: home, NODE_EXTRA_CA_CERTS: join(root, "cert.pem") };
  const go = (args, more = {}) =>
    run(plog.command, [...plog.args, ...args], { cwd: work, env: { ...env, ...more } });
  const json = (r) => {
    try {
      return JSON.parse(r.out);
    } catch {
      return {};
    }
  };

  let r = await go(["--version"]);
  ok(
    `--version says ${version}, and nothing in the folder is run`,
    r.code === 0 && r.out.trim() === version,
    r,
  );
  r = await go(["search", "-h"]);
  ok("help", r.code === 0 && r.out.includes("EXAMPLES"), r);

  r = await go(["skill", "install"]);
  const list = json(await go(["skill", "list"])).skills ?? [];
  ok(
    "skill install, for both agents",
    r.code === 0 &&
      list.filter((s) => s.scope === "project" && s.status === "current").length === 2,
    [r, list],
  );

  const { privateKey } = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  writeFileSync(
    join(home, "sa.json"),
    JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey)),
  );
  r = await go([
    "conn",
    "add",
    "try",
    "--platform",
    platform,
    "--log-api-key",
    "made-up-id",
    "--log-api-secret",
    "made-up-secret",
    "--sa-id",
    "11111111-2222-4333-8444-555555555555",
    "--sa-jwk-file",
    join(home, "sa.json"),
  ]);
  ok("conn add", r.code === 0, r);
  ok(
    "the profile is in the home folder, not where .env says",
    existsSync(join(home, ".plog", "connections.json")) && !existsSync(join(home, "wrong")),
  );
  if (!windows)
    ok(
      "only its owner can read the profile",
      ((statSync(join(home, ".plog", "connections.json"), { throwIfNoEntry: false })?.mode ??
        0o77) &
        0o77) ===
        0,
    );
  r = await go(["token", "get", "try"]);
  ok("token get signs with the key", r.code === 0 && r.out.trim() === "made-up", r);

  r = await go(["search", "try", "-c", "am-core", "--since", "30m", "-o", "found"]);
  const saved = existsSync(join(work, "found", "events.jsonl"))
    ? readFileSync(join(work, "found", "events.jsonl"), "utf8")
    : "";
  ok(
    "search saves both pages exactly as sent",
    r.code === 0 && saved === `${events.join("\n")}\n`,
    [r, saved.length],
  );
  r = await go(["patterns", "--in", join("found", "events.jsonl")]);
  ok("patterns of the saved file", r.code === 0 && json(r).patterns === 1, r);

  tunnels.length = 0;
  r = await go(["search", "try", "-c", "am-core", "--since", "30m", "-o", "proxied"], {
    HTTPS_PROXY: proxyUrl,
  });
  ok(
    usesProxy ? "goes through HTTPS_PROXY" : "this Node can't use HTTPS_PROXY by itself",
    r.code === 0 && tunnels.length > 0 === usesProxy,
    [r, tunnels],
  );

  r = await go(["search", "try", "-c", "am-core", "--since", "30m", "-o", "x"], {
    NODE_EXTRA_CA_CERTS: "",
  });
  ok(
    "an unknown certificate: says so, and what to do",
    r.code !== 0 && /TLS error \(/.test(r.err) && /NODE_EXTRA_CA_CERTS/.test(r.err),
    r,
  );
  await go([
    "conn",
    "add",
    "nowhere",
    "--no-validate",
    "--platform",
    "https://openam-nowhere.invalid",
    "--log-api-key",
    "a",
    "--log-api-secret",
    "b",
  ]);
  r = await go(["search", "nowhere", "-c", "am-core", "--since", "30m", "-o", "x"]);
  ok("an unknown host: says so", r.code !== 0 && /host not found/.test(r.err), r);
}

/* ---------- installing ---------- */

const sums = readFileSync(join(files, "SHA256SUMS"), "utf8")
  .trim()
  .split("\n")
  .map((l) => l.split("  "));
ok(
  "SHA256SUMS names every file, and is right",
  sums.length === readdirSync(files).length - 1 &&
    sums.every(
      ([sum, f]) =>
        createHash("sha256")
          .update(readFileSync(join(files, f)))
          .digest("hex") === sum,
    ),
);

const bin = join(root, "bin");
const program = join(bin, windows ? "plog.exe" : "plog");
const install = (env = {}) => {
  const all = { PLOG_DOWNLOAD: download, PLOG_INSTALL_DIR: bin, ...env };
  return windows
    ? run(
        "powershell",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(files, "install.ps1")],
        { env: all },
      )
    : run("sh", [join(files, "install.sh")], { env: all });
};

broken = true;
let r = await install();
ok(
  "a damaged download isn't installed",
  r.code !== 0 && /wrong[\s|]+checksum/.test(r.err + r.out) && !existsSync(program),
  r,
);
broken = false;
r = await install();
ok("the install script", r.code === 0 && existsSync(program), r);
if (!windows) {
  ok("says how to put it in PATH", /isn't in your PATH yet/.test(r.out), r);
  const other = join(root, "other");
  mkdirSync(other);
  writeFileSync(join(other, "plog"), "#!/bin/sh\necho 'pppd log viewer'\n", { mode: 0o755 });
  r = await install({ PATH: [other, bin, process.env.PATH].join(delimiter) });
  ok(
    "again, over the first; warns that another plog comes first",
    r.code === 0 && r.out.includes(`still runs ${join(other, "plog")}`),
    r,
  );
  r = await install({ PATH: [bin, other, process.env.PATH].join(delimiter) });
  ok("no warning when ours comes first", r.code === 0 && !/Careful|PATH yet/.test(r.out), r);
  r = await install({ PLOG_INSTALL_DIR: other });
  ok(
    "doesn't replace another program",
    r.code !== 0 &&
      /is another program/.test(r.err) &&
      readFileSync(join(other, "plog"), "utf8").includes("pppd"),
    r,
  );
}

const prefix = join(root, "npm");
r = await run(
  "npm",
  [
    "install",
    "--global",
    "--prefix",
    prefix,
    "--no-audit",
    "--no-fund",
    join(files, `plog-${version}.tgz`),
  ],
  { shell: windows },
);
ok("npm install", r.code === 0, r);
const script = join(
  prefix,
  ...(windows ? [] : ["lib"]),
  "node_modules",
  "@autumnfallenwang",
  "plog",
  "dist",
  "cli.js",
);
ok("npm makes the plog command", existsSync(join(prefix, windows ? "plog.cmd" : "bin/plog")));

const [major, minor] = process.versions.node.split(".").map(Number);
await exercise("single program", { command: program, args: [] }, { usesProxy: true });
await exercise(
  `npm package on Node ${process.versions.node}`,
  { command: process.execPath, args: [script] },
  { usesProxy: major > 24 || (major === 24 && minor >= 14) },
);

for (const s of [tenant, proxy, page]) {
  s.closeAllConnections();
  s.close();
}
rmSync(root, { recursive: true, force: true, maxRetries: 5 });
console.log(
  failed
    ? `\n${failed} FAILED`
    : `\nplog ${version}: everything works on ${process.platform}-${process.arch}`,
);
process.exitCode = failed ? 1 : 0;
