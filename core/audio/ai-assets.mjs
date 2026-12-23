#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isDirectCliRun, resolvePythonBin } from "../render/server.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_IMAGE_WRAPPER = path.join(os.homedir(), ".kilo/skills/ai-image-generation/scripts/generate.py");
const DEFAULT_TTS_WRAPPER = path.join(os.homedir(), ".kilo/skills/ai33-tts/scripts/tts.py");
const DEFAULTS = {
  model: "gpt-image-2.6-flare",
  quality: "high",
  voice: "Aaron Ralby",
  speed: "1",
};

export function parseArgs(argv) {
  const opts = {
    image: false,
    tts: false,
    prompt: "",
    promptFile: "",
    text: "",
    scriptFile: "",
    outDir: "out/ai-assets",
    model: DEFAULTS.model,
    size: "1280x720",
    quality: DEFAULTS.quality,
    reference: "",
    voice: DEFAULTS.voice,
    speed: DEFAULTS.speed,
    imageWrapper: process.env.A6_IMAGE_WRAPPER || DEFAULT_IMAGE_WRAPPER,
    ttsWrapper: process.env.AI33_TTS_WRAPPER || DEFAULT_TTS_WRAPPER,
    dryRun: false,
    allowNetwork: false,
    force: false,
    help: false,
  };
  const values = {
    "--prompt": "prompt",
    "--prompt-file": "promptFile",
    "--text": "text",
    "--script-file": "scriptFile",
    "--out-dir": "outDir",
    "--model": "model",
    "--size": "size",
    "--quality": "quality",
    "--ref": "reference",
    "--voice-name": "voice",
    "--speed": "speed",
    "--image-wrapper": "imageWrapper",
    "--tts-wrapper": "ttsWrapper",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--image") opts.image = true;
    else if (arg === "--tts") opts.tts = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--allow-network") opts.allowNetwork = true;
    else if (arg === "--force") opts.force = true;
    else if (values[arg]) {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      opts[values[arg]] = argv[++i];
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

export function printHelp() {
  console.log(`Optional AI image and AI33 TTS assets for explainer-video

No operation runs without --image or --tts. Use --dry-run for an offline plan.
Live execution also requires --allow-network. Generation and synthesis are
billable; review the plan and obtain approval before enabling either provider.

Usage:
  node core/audio/ai-assets.mjs --dry-run --image --tts \\
    --prompt "Minimal editorial illustration of a branching river" \\
    --script-file narration.txt --out-dir out/scene-01

  node core/audio/ai-assets.mjs --image --tts --allow-network \\
    --prompt-file image-prompt.txt --script-file narration.txt \\
    --out-dir out/scene-01

Flags:
  --image                 Request one A6API image through the global wrapper
  --tts                   Request AI33 speech through the global wrapper
  --allow-network         Explicitly permit the selected billable operation(s)
  --dry-run               Print the plan without reading keys or calling providers
  --prompt <text>         Image prompt (or use --prompt-file)
  --prompt-file <path>    UTF-8 image prompt file
  --text <text>           Narration text (or use --script-file)
  --script-file <path>    UTF-8 narration file
  --out-dir <path>        Asset directory (default out/ai-assets)
  --model <id>            A6 image model (default ${DEFAULTS.model})
  --size <WxH>            Requested image size (default 1280x720)
  --quality <level>       low, medium, high, or auto (default high)
  --ref <path>            One reference image for A6 image editing
  --voice-name <name>     Exact AI33 clone voice (default ${DEFAULTS.voice})
  --speed <number>        AI33 speed 0.5..1.5 (default 1)
  --force                 Pass --force to selected global wrappers; use carefully
  --image-wrapper <path>  Override global generate.py (or A6_IMAGE_WRAPPER)
  --tts-wrapper <path>    Override global tts.py (or AI33_TTS_WRAPPER)

Environment:
  A6_API                  Required only for --image with network enabled
  AI33_API                Required only for --tts with network enabled
  EXPLAINER_PYTHON/PYTHON Optional Python 3 executable override
  A6_IMAGE_WRAPPER        Optional global image wrapper path override
  AI33_TTS_WRAPPER        Optional global TTS wrapper path override

Outputs: image.png, narration.wav, captions.srt, captions.json, manifest.json.
AI33's wrapper requests no transcript. Captions are therefore estimated from
narration clauses and measured WAV duration, not word-aligned provider timing.
`);
}

function readInput(inline, file, label) {
  if (inline && file) throw new Error(`Use only one of inline or file input for ${label}`);
  const value = file ? fs.readFileSync(path.resolve(file), "utf8") : inline;
  if (!value.trim()) throw new Error(`Provide non-empty ${label} input`);
  return value.trim();
}

function assertOutputAvailable(file, label) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile() || fs.statSync(file).size === 0) {
    throw new Error(`${label} wrapper completed without a usable output: ${file}`);
  }
}

function validateOptions(opts) {
  if (!opts.image && !opts.tts) throw new Error("Select --image and/or --tts; no operation is selected");
  if (opts.image) {
    if (!/^\d+x\d+$/.test(opts.size)) throw new Error("--size must look like WIDTHxHEIGHT");
    if (!["low", "medium", "high", "auto"].includes(opts.quality)) {
      throw new Error("--quality must be low, medium, high, or auto");
    }
    opts.prompt = opts.dryRun
      ? (opts.promptFile ? `<${path.resolve(opts.promptFile)}>` : opts.prompt || "<missing prompt>")
      : readInput(opts.prompt, opts.promptFile, "image prompt");
  }
  if (opts.tts) {
    const speed = Number(opts.speed);
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 1.5) {
      throw new Error("--speed must be between 0.5 and 1.5");
    }
    opts.text = opts.dryRun
      ? (opts.scriptFile ? `<${path.resolve(opts.scriptFile)}>` : opts.text || "<missing narration>")
      : readInput(opts.text, opts.scriptFile, "narration");
  }
  return opts;
}

function wrapperCommand(python, wrapper, args) {
  return [python, wrapper, ...args].map((value) => JSON.stringify(String(value))).join(" ");
}

function assertUsableFile(file, label) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new Error(`${label} not found: ${file}. Install the global skill or set its wrapper override.`);
  }
}

function preflight(opts, outDir, env) {
  const python = resolvePythonBin();
  const commands = [];
  if (opts.image) {
    assertUsableFile(opts.imageWrapper, "A6 image wrapper");
    if (!env.A6_API?.trim()) throw new Error("A6_API is required for --image with network enabled");
    const args = ["--prompt", opts.prompt, "--out", path.join(outDir, "image.png"), "--model", opts.model,
      "--size", opts.size, "--quality", opts.quality, "--state-dir", path.join(outDir, ".provider-state/image"), "--json"];
    if (opts.reference) args.push("--ref", path.resolve(opts.reference));
    if (opts.force) args.push("--force");
    commands.push({ provider: "a6api-image", command: wrapperCommand(python, opts.imageWrapper, args), args: [python, opts.imageWrapper, ...args] });
  }
  if (opts.tts) {
    assertUsableFile(opts.ttsWrapper, "AI33 TTS wrapper");
    if (!env.AI33_API?.trim()) throw new Error("AI33_API is required for --tts with network enabled");
    const args = ["--text", opts.text, "--out", path.join(outDir, "narration.wav"), "--voice-name", opts.voice,
      "--speed", opts.speed, "--state-dir", path.join(outDir, ".provider-state/tts"), "--json"];
    if (opts.force) args.push("--force");
    commands.push({ provider: "ai33-tts", command: wrapperCommand(python, opts.ttsWrapper, args), args: [python, opts.ttsWrapper, ...args] });
  }
  return commands;
}

function runWrapper(command, env) {
  const result = spawnSync(command.args[0], command.args.slice(1), {
    cwd: REPO_ROOT,
    encoding: "utf8",
    windowsHide: true,
    env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command.provider} failed: ${(result.stderr || result.stdout || "unknown error").trim()}`);
  }
  const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
  try {
    return JSON.parse(lines.at(-1));
  } catch {
    throw new Error(`${command.provider} returned invalid JSON: ${result.stdout.trim()}`);
  }
}

function probeDuration(mediaPath) {
  const result = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1", mediaPath], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(`ffprobe failed for ${mediaPath}: ${result.stderr.trim()}`);
  const duration = Number(result.stdout.trim());
  if (!Number.isFinite(duration) || duration <= 0) throw new Error(`Invalid WAV duration for ${mediaPath}`);
  return duration;
}

function convertWav(mediaPath) {
  const temporary = `${mediaPath}.48k.tmp.wav`;
  const result = spawnSync("ffmpeg", ["-y", "-i", mediaPath, "-ar", "48000", "-ac", "2", temporary], {
    encoding: "utf8", windowsHide: true,
  });
  if (result.status !== 0) {
    fs.rmSync(temporary, { force: true });
    throw new Error(`ffmpeg WAV conversion failed: ${result.stderr.trim()}`);
  }
  fs.copyFileSync(temporary, mediaPath);
  fs.rmSync(temporary, { force: true });
}

export function estimateCues(text, duration) {
  const clauses = text.split(/(?<=[.!?。！？])\s+|\n+/).map((part) => part.trim()).filter(Boolean);
  if (!clauses.length) throw new Error("Narration has no captionable text");
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("Caption duration must be positive");
  const weights = clauses.map((clause) => Math.max(1, [...clause].length));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const usable = duration;
  let cursor = 0;
  return clauses.map((clause, index) => {
    const start = cursor;
    cursor = index === clauses.length - 1 ? usable : cursor + usable * weights[index] / total;
    return { start: Number(start.toFixed(3)), end: Number(cursor.toFixed(3)), text: clause, words: [] };
  });
}

function formatSrtTime(seconds) {
  const total = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(total / 3600000);
  const minutes = Math.floor(total / 60000) % 60;
  const secs = Math.floor(total / 1000) % 60;
  const ms = total % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function writeCaptions(outDir, text, voice, duration) {
  const cues = estimateCues(text, duration);
  const srt = cues.map((cue, index) => `${index + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${cue.text}\n`).join("\n");
  const payload = { engine: "ai33-tts", voice, duration: Number(duration.toFixed(3)), timing: "estimated", cues, words: [] };
  fs.writeFileSync(path.join(outDir, "captions.srt"), srt, "utf8");
  fs.writeFileSync(path.join(outDir, "captions.json"), JSON.stringify(payload, null, 2) + "\n", "utf8");
  return payload;
}

export function run(opts, { env = process.env } = {}) {
  validateOptions(opts);
  const outDir = path.resolve(opts.outDir);
  if (!opts.dryRun && !opts.allowNetwork) {
    throw new Error("Network disabled; review --dry-run and add --allow-network after cost approval");
  }
  if (opts.dryRun) {
    const plan = { ok: true, dryRun: true, outDir, operations: [] };
    if (opts.image) plan.operations.push({ provider: "a6api-image", output: path.join(outDir, "image.png"), model: opts.model, size: opts.size, quality: opts.quality });
    if (opts.tts) plan.operations.push({ provider: "ai33-tts", output: path.join(outDir, "narration.wav"), voice: opts.voice, speed: Number(opts.speed), captions: "estimated" });
    return plan;
  }
  const commands = preflight(opts, outDir, env);
  fs.mkdirSync(outDir, { recursive: true });
  const manifestPath = path.join(outDir, "manifest.json");
  const previous = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : null;
  const manifest = {
    ...previous,
    ok: true,
    dryRun: false,
    outDir,
    assets: { ...(previous?.assets || {}) },
    captions: previous?.captions || null,
  };
  for (const command of commands) {
    const result = runWrapper(command, env);
    if (command.provider === "a6api-image") {
      const image = path.join(outDir, "image.png");
      assertOutputAvailable(image, command.provider);
      manifest.assets.image = { path: image, cached: result.cached, requestId: result.request_id };
    } else {
      const wav = path.join(outDir, "narration.wav");
      assertOutputAvailable(wav, command.provider);
      convertWav(wav);
      const duration = probeDuration(wav);
      manifest.captions = writeCaptions(outDir, opts.text, opts.voice, duration);
      manifest.assets.tts = { path: wav, cached: result.cached, taskId: result.task_id, duration };
    }
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return manifest;
}

if (isDirectCliRun(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help || !process.argv.slice(2).length) {
      printHelp();
    } else {
      const result = run(opts);
      console.log(JSON.stringify(result));
    }
  } catch (error) {
    console.error(`[ai-assets] ${error.message}`);
    process.exitCode = 1;
  }
}
