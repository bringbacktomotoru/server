import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

let child;
let baseUrl;

beforeAll(async () => {
  child = spawn(process.execPath, ["adapters/node.js"], {
    cwd: process.cwd(),
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const [chunk] = await once(child.stdout, "data");
  const match = chunk.toString().match(/http:\/\/127\.0\.0\.1:(\d+)/);
  if (!match) throw new Error(`Server did not report its address: ${chunk}`);
  baseUrl = match[0];
});

afterAll(() => {
  child?.kill();
});

it("serves a valid HTTP response with a single Content-Length", async () => {
  const response = await fetch(`${baseUrl}/health`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "healthy" });
  expect(response.headers.get("content-length")).toBe("20");
});

it("serves the explicitly configured APK manifest and matching asset directory", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tomotoru-node-manifest-"));
  const manifestFile = path.join(dir, "pkg.json");
  fs.mkdirSync(path.join(dir, "dl"));
  fs.writeFileSync(manifestFile, JSON.stringify({
    version: 1027,
    mainsxr: { size: 4, md5: "TEST" },
    sxrlist: [],
  }));
  fs.writeFileSync(path.join(dir, "dl", "main.sxr"), "test");
  const server = spawn(process.execPath, ["adapters/node.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env, HOST: "127.0.0.1", PORT: "0",
      PUBLIC_DIR: dir, PKG_MANIFEST_FILE: manifestFile,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    const match = chunk.toString().match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if (!match) throw new Error(`Server did not report its address: ${chunk}`);
    const pkg = await (await fetch(`${match[0]}/pkg.json`)).json();
    expect(pkg.mainsxr.md5).toBe("TEST");
    expect(pkg.mainsxr.url).toBe(`${match[0]}/dl/main.sxr`);
    expect(await (await fetch(pkg.mainsxr.url)).text()).toBe("test");
  } finally {
    server.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
