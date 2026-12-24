import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WRAPPER = path.join(ROOT, "Start-VideoProduction.ps1");
const windowsOnly = { skip: process.platform !== "win32" };

function runWrapper(args, { wrapper = WRAPPER, env = {} } = {}) {
  return spawnSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", wrapper, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    windowsHide: true,
  });
}

function tempDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "video-production-wrapper-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("default action prints help without rendering", windowsOnly, (t) => {
  const directory = tempDirectory(t);
  const wrapper = path.join(directory, "Start-VideoProduction.ps1");
  const bin = path.join(directory, "bin");
  const log = path.join(directory, "node.log");
  fs.copyFileSync(WRAPPER, wrapper);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "node.cmd"), `@echo off\r\necho called>> "${log}"\r\n`);

  const result = runWrapper([], {
    wrapper,
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Video Production helper/);
  assert.match(result.stdout, /-Action Preflight/);
  assert.match(result.stdout, /-Action Fframes/);
  assert.equal(fs.existsSync(log), false);
});

test("render requires an explicit target and MP4 output", windowsOnly, () => {
  const missingTarget = runWrapper(["-Action", "Render", "-Output", "out/film.mp4"]);
  assert.equal(missingTarget.status, 1);
  assert.match(missingTarget.stderr, /Render requires -Target/);

  const missingOutput = runWrapper(["-Action", "Render", "-Target", "scene.html"]);
  assert.equal(missingOutput.status, 1);
  assert.match(missingOutput.stderr, /Render requires -Output/);
});

test("renderer delegation is narration-free unless voice is explicit", windowsOnly, (t) => {
  const directory = tempDirectory(t);
  const wrapper = path.join(directory, "Start-VideoProduction.ps1");
  const bin = path.join(directory, "bin");
  const log = path.join(directory, "node.log");
  fs.copyFileSync(WRAPPER, wrapper);
  fs.mkdirSync(path.join(directory, "core"), { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(directory, "core", "build-film.mjs"), "");
  fs.writeFileSync(path.join(bin, "node.cmd"), `@echo off\r\necho %*>> "${log}"\r\nexit /b 0\r\n`);
  const env = {
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    FAKE_NODE_LOG: log,
  };

  const silent = runWrapper(["-Action", "Render", "-Target", "scene.html", "-Aspect", "9:16", "-Output", "out/film.mp4"], { wrapper, env });
  assert.equal(silent.status, 0, silent.stderr);
  const voiced = runWrapper(["-Action", "Render", "-Target", "scene.html", "-Output", "out/voiced.mp4", "-WithVoice"], { wrapper, env });
  assert.equal(voiced.status, 0, voiced.stderr);

  const calls = fs.readFileSync(log, "utf8").trim().split(/\r?\n/);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /core\\build-film\.mjs/);
  assert.match(calls[0], /--aspect 9:16/);
  assert.match(calls[0], /--out out\/film\.mp4/);
  assert.match(calls[0], /--no-voice/);
  assert.doesNotMatch(calls[1], /--no-voice/);
  assert.match(voiced.stdout, /may make a narration provider network request/);
});

test("fframes fails closed when no local module is supplied", windowsOnly, () => {
  const result = runWrapper(["-Action", "Fframes"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /optional and is not bundled/);
  assert.match(result.stderr, /no download will be attempted/);
});

test("fframes runs only an explicit local module and forwards arguments", windowsOnly, (t) => {
  const directory = tempDirectory(t);
  const wrapper = path.join(directory, "Start-VideoProduction.ps1");
  const runner = path.join(directory, "run.ps1");
  const modulePath = path.join(directory, "local-module.mjs");
  const marker = path.join(directory, "marker.json");
  fs.copyFileSync(WRAPPER, wrapper);
  fs.writeFileSync(modulePath, "import fs from \"node:fs\";\nfs.writeFileSync(process.env.FRAMES_MARKER, JSON.stringify(process.argv.slice(2)));\nconsole.log(\"local module ran\");\n");
  fs.writeFileSync(runner, `& "${wrapper}" -Action Fframes -ModulePath "${modulePath}" -ModuleArgs @("--help", "hello world")\nexit $LASTEXITCODE\n`);

  const result = spawnSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", runner], {
    encoding: "utf8",
    env: { ...process.env, FRAMES_MARKER: marker },
    windowsHide: true,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /local module ran/);
  assert.deepEqual(JSON.parse(fs.readFileSync(marker, "utf8")), ["--help", "hello world"]);
});
