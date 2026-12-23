# Optional AI image and AI33 TTS assets

The deterministic code-rendered workflow remains the default and needs no paid image or video API. This optional adapter generates assets for one scene or a small sample project through the existing global `/ai-image-generation` and `/ai33-tts` wrappers. It does not contain a provider API client and does not change the normal film builder.

## Requirements

- Node.js and Python 3; the project uses `EXPLAINER_PYTHON` or `PYTHON` when set, otherwise its normal Python resolution.
- FFmpeg and `ffprobe` on `PATH` for WAV conversion, duration measurement, and caption timing.
- The global wrappers at:
  - `%USERPROFILE%\.kilo\skills\ai-image-generation\scripts\generate.py`
  - `%USERPROFILE%\.kilo\skills\ai33-tts\scripts\tts.py`
- `A6_API` for image generation/editing and `AI33_API` for cloned-voice synthesis. Set these in the environment, not in project files or shell history. They are required only for the corresponding live operation.

Override wrapper locations with `A6_IMAGE_WRAPPER` and `AI33_TTS_WRAPPER`, or `--image-wrapper` and `--tts-wrapper`. This supports other checkouts and offline test doubles without copying either wrapper into the repository.

## Dry-run first

From the repository root:

```powershell
npm run assets:ai -- --dry-run --image --tts `
  --prompt "Minimal editorial paper-cut illustration of a branching river" `
  --text "Every scene begins with a clear idea. Assets remain optional." `
  --out-dir out/scene-01
```

Use `--dry-run` for an offline plan. It prints the selected operations and output paths without reading credentials, checking wrappers, creating output directories, or making network requests. No operation runs unless `--image` or `--tts` is selected. Live execution additionally requires `--allow-network`; omitting it fails closed before wrapper execution.

## Generate one scene's assets

Review the plan, confirm the number of billable operations and the provider's current price, then explicitly authorize that generation. For example, one image and one short narration request:

```powershell
npm run assets:ai -- --image --tts --allow-network `
  --prompt-file scene-01/image-prompt.txt `
  --script-file scene-01/narration.txt `
  --voice-name "Aaron Ralby" `
  --speed 1.0 `
  --model gpt-image-2.6-flare `
  --size 1280x720 `
  --quality high `
  --out-dir out/scene-01
```

Use only `--image` or only `--tts` to authorize just one provider. `--ref path/to/reference.png` selects the global wrapper's image-edit route. `--force` is forwarded to both selected wrappers and can cause new paid requests; do not use it for routine retries. The wrappers' own state directories are kept under `out/scene-01/.provider-state/` so identical requests can reuse or resume saved results.

Outputs:

| File | Purpose |
| --- | --- |
| `image.png` | One generated or edited raster asset; inspect actual dimensions before use. |
| `narration.wav` | AI33 audio converted in place to 48 kHz stereo for `mix_master.py --voice`. |
| `captions.srt` | Subtitle file based on narration clauses and measured audio duration. |
| `captions.json` | Project-shaped `{ engine, voice, duration, cues, words }` caption data. |
| `manifest.json` | Output paths and non-secret wrapper request/task metadata. |

The generated image is an asset file, not an automatic modification to scene HTML. Reference it explicitly from the scene and preserve deterministic rendering. The WAV can be passed to `core/audio/mix_master.py --voice out/scene-01/narration.wav`; review caption timings against the audio before rendering.

## Caption limitation

The existing AI33 wrapper sets `with_transcript` to `false` and returns audio plus task metadata, not word boundaries or an SRT. This adapter therefore writes **estimated**, clause-level captions proportional to clause length over the measured WAV duration. `captions.json` marks them as `"timing": "estimated"` and has an empty `words` array. They are not provider-aligned captions. Use the existing `tts_align.py` or OpenSpeaker workflow when word-level alignment is required; do not describe these estimates as exact synchronization.

Image size and quality are requests, not guaranteed output properties. Provider catalog visibility does not guarantee account entitlement or available credits. Wrapper recovery state is local and is not provider-side idempotency.

## Offline verification

```powershell
npm run test:ai-assets
node core/audio/ai-assets.mjs --help
```

The focused tests use temporary fake wrappers and a locally generated WAV. They make no provider requests and require no real credentials. They cover dry-run behavior, network/credential gates, wrapper argument delegation, WAV conversion, caption output, and CLI help.
