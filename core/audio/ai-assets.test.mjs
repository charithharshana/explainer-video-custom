import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { estimateCues, parseArgs, run } from "./ai-assets.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLI = path.join(ROOT, "core/audio/ai-assets.mjs");

function options(overrides = {}) {
  return {
    ...parseArgs(["--image", "--tts", "--prompt", "A paper river", "--text", "First clause. Second clause."]),
    outDir: "unused",
    ...overrides,
  };
}

test("dry-run needs neither credentials nor wrapper files and writes nothing", () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-assets-dry-"));
  const target = path.join(outDir, "nested");
  try {
    const result = run(options({ dryRun: true, outDir: target, imageWrapper: "missing-image.py", ttsWrapper: "missing-tts.py" }), { env: {} });
    assert.equal(result.dryRun, true);
    assert.equal(result.operations.length, 2);
    assert.equal(fs.existsSync(target), false);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("network and credential gates fail before wrapper execution", () => {
  assert.throws(() => run(options(), { env: {} }), /Network disabled/);
  assert.throws(() => run(options({ allowNetwork: true, tts: false }), { env: {} }), /A6_API is required/);
  assert.throws(() => run(options({ allowNetwork: true, image: false }), { env: {} }), /AI33_API is required/);
});

test("caption estimates are bounded, ordered, and explicitly not word aligned", () => {
  const cues = estimateCues("Short. A considerably longer clause!", 4);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 0);
  assert.equal(cues.at(-1).end, 4);
  assert.ok(cues[0].end > cues[0].start);
  assert.ok(cues[1].start >= cues[0].end);
  assert.ok(cues.every((cue) => cue.words.length === 0));
});

test("CLI help and dry-run execute without provider access", () => {
  const help = execFileSync(process.execPath, [CLI, "--help"], { encoding: "utf8" });
  assert.match(help, /--allow-network/);
  assert.match(help, /A6_API/);
  assert.match(help, /AI33_API/);
  const output = execFileSync(process.execPath, [CLI, "--dry-run", "--image", "--tts", "--prompt", "Paper boats", "--text", "A sample scene."], { encoding: "utf8", env: { ...process.env, A6_API: "", AI33_API: "" } });
  const plan = JSON.parse(output);
  assert.equal(plan.dryRun, true);
  assert.equal(plan.operations.length, 2);
});

test("fake wrappers verify delegation and produce project-compatible assets offline", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-assets-offline-"));
  const outDir = path.join(temp, "scene");
  const log = path.join(temp, "calls.jsonl");
  const imageWrapper = path.join(temp, "image.py");
  const ttsWrapper = path.join(temp, "tts.py");
  const fake = String.raw`import json, os, struct, sys, wave
args = sys.argv[1:]
with open(os.environ["FAKE_CALL_LOG"], "a", encoding="utf-8") as stream:
    stream.write(json.dumps(args) + "\n")
out = args[args.index("--out") + 1]
os.makedirs(os.path.dirname(out), exist_ok=True)
if out.endswith(".png"):
    with open(out, "wb") as stream:
        stream.write(b"fake png")
    print(json.dumps({"status": "done", "cached": False, "request_id": "offline-image"}))
else:
    with wave.open(out, "wb") as stream:
        stream.setnchannels(1)
        stream.setsampwidth(2)
        stream.setframerate(24000)
        stream.writeframes(struct.pack("<h", 0) * 24000)
    print(json.dumps({"status": "done", "cached": False, "task_id": "offline-tts"}))
`;
  try {
    fs.writeFileSync(imageWrapper, fake);
    fs.writeFileSync(ttsWrapper, fake);
    const result = run(options({
      allowNetwork: true,
      outDir,
      imageWrapper,
      ttsWrapper,
    }), { env: { ...process.env, A6_API: "fake", AI33_API: "fake", FAKE_CALL_LOG: log } });
    assert.equal(result.assets.image.requestId, "offline-image");
    assert.equal(result.assets.tts.taskId, "offline-tts");
    assert.equal(result.captions.timing, "estimated");
    const imageOnly = run(options({
      allowNetwork: true,
      tts: false,
      outDir,
      imageWrapper,
    }), { env: { ...process.env, A6_API: "fake", FAKE_CALL_LOG: log } });
    assert.equal(imageOnly.assets.tts.taskId, "offline-tts");
    assert.equal(imageOnly.captions.timing, "estimated");
    const ttsOnly = run(options({
      allowNetwork: true,
      image: false,
      outDir,
      ttsWrapper,
    }), { env: { ...process.env, AI33_API: "fake", FAKE_CALL_LOG: log } });
    assert.equal(ttsOnly.assets.image.requestId, "offline-image");
    assert.ok(fs.statSync(path.join(outDir, "image.png")).size > 0);
    assert.ok(fs.statSync(path.join(outDir, "narration.wav")).size > 1000);
    assert.match(fs.readFileSync(path.join(outDir, "captions.srt"), "utf8"), /00:00:00,000 -->/);
    const captions = JSON.parse(fs.readFileSync(path.join(outDir, "captions.json"), "utf8"));
    assert.equal(captions.engine, "ai33-tts");
    assert.equal(captions.duration, 1);
    const calls = fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(calls.length, 4);
    assert.ok(calls[0].includes("--prompt"));
    assert.ok(calls[1].includes("--voice-name"));
    assert.ok(calls.every((args) => args.includes("--json")));
    const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=sample_rate,channels", "-of", "json", path.join(outDir, "narration.wav")], { encoding: "utf8" });
    const stream = JSON.parse(probe.stdout).streams[0];
    assert.equal(stream.sample_rate, "48000");
    assert.equal(stream.channels, 2);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
