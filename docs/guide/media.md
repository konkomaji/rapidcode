# Images, speech, video and voice

RapidCode runs every Rapid Router media model from the same session. You can do it in two ways:

- **Switch to a media model** with `/model` (for example `/model image flux`). Each prompt you type then goes to that model, until `/chat` takes you back.
- **Use a one-shot command** such as `/image a hornbill`. It runs one request and keeps your current chat model.

Each result is noted in the conversation (the saved file path, or the transcript or translation), so a chat model can refer to it later.

## One-shot commands

| Command | Does | Endpoint |
| --- | --- | --- |
| `/image <prompt>` | generate an image | `/images/generations` |
| `/image --edit <file> [prompt]` | edit an image | `/images/edits` |
| `/say <text>` | text to speech | `/audio/speech` |
| `/transcribe <audio file>` | speech to text | `/audio/transcriptions` |
| `/translate [code] <text>` | translate text | `/translate` |
| `/video <prompt>` | render a video | `/videos/generations` |
| `/voice <audio file>` | ask by voice: transcript, reply text and a spoken reply | `/voice/chat` |

Options go **before** the prompt. A `--` that appears later in the prompt is kept as text. To quote a path with spaces, use `"my file.wav"`. A lone `--` ends the options.

### Which model is used

1. `--model <id or search>`: an exact id, or a search that matches exactly one model of that kind. RapidCode remembers it for the next time.
2. Otherwise, the model you last used for that kind (saved as `defaults.<kind>` in `~/.rapidcode/config.json`).
3. Otherwise, the current model, when it is of that kind.
4. Otherwise, the only model of that kind, if there is just one.
5. Otherwise, RapidCode asks you to pass `--model`. `/models image` lists the choices.

`/translate` always uses `sarvam/mayura`. `/voice` uses the server's default models unless you pass `--model` (the chat model), `--stt` or `--tts`.

### Options

| Command | Options |
| --- | --- |
| `/image` | `--model`, `--n 1-4`, `--size WxH`, `--edit <file or https URL>`, `--mask <file>` (for erase and fill models) |
| `/say` | `--model`, `--voice <name>`, `--lang <code>` (Sarvam models default to `hi-IN`) |
| `/transcribe` | `--model`, `--lang <code>` |
| `/translate` | `--to <code>` (default `hi-IN`), `--from <code>` (default: detected). `/translate ta-IN Good morning` also works |
| `/video` | `--model`, `--resume <id>` |
| `/voice` | `--model`, `--stt`, `--tts`, `--voice`, `--lang`, `--system <prompt>`, `--format mp3\|wav\|opus\|aac\|flac\|pcm` |

When a media model is current, typed prompts take the same options. For example, `--n 2 two kites` with an image model selected makes two images.

## Files

- Outputs are saved under `rapidcode-output/` in the current folder, with names like `image-2026-12-04T10-00-00-000Z.png`. An existing file is never overwritten; a `-1`, `-2` suffix is added instead.
- The file extension comes from the file's own bytes, not from the server. A result that is not the expected kind of media is refused.
- Saved files open in your OS viewer. To turn this off, start with `--no-open` or set `RAPIDCODE_NO_OPEN=1`.
- Results sent as links are downloaded over https only, and only when the content type is image, audio or video. The size cap is 500 MB for video and 50 MB for everything else.
- Input files are checked before anything is sent:
  - Image edits take PNG, JPEG or WEBP under 8 MB.
  - Transcription works best with wav or mp3. Files over 15 MB get a warning.
  - `/voice` takes audio up to 15 MB.

Add `rapidcode-output/` to your project's `.gitignore`.

## Video

- RapidCode asks before it starts, because video **bills a flat price when the render starts**. The price is shown as soon as the render begins.
- It checks progress every 5 seconds (polling is free) and saves the MP4 when the render is done.
- Ctrl+C stops waiting, but the render goes on. After 15 minutes RapidCode stops waiting, and the render still goes on. In both cases it prints a command to fetch the video later:

  ```
  /video --resume vid_8f21
  ```

  `--resume` starts nothing new and bills nothing.
- If the render fails after it started, RapidCode says the start was billed and records that cost in `/cost`.

## Costs and failures

- Each result prints what it cost, and the session ledger (`/cost`) records it.
- Spend caps (`/cap`) apply to media requests just as they do to chat.
- A request that fails prints the provider's error. It is not billed: images bill per image returned, and video bills only once a render has started.
- `/voice` runs three billed stages (speech-to-text, chat, then text-to-speech) and shows each stage's cost. If a later stage fails, the message names the stages that were already billed.
- Long `/say` text shows its character count first, because speech is billed per character.

## Live check (for contributors)

`npm run smoke` runs a real round-trip for each kind against the live API. It spends real money, so it does nothing unless `RAPIDCODE_SMOKE=1` and `RAPIDROUTER_API_KEY` are set. Each kind runs only when you name its model:

```
RAPIDCODE_SMOKE=1 RAPIDCODE_SMOKE_IMAGE=<model> RAPIDCODE_SMOKE_TTS=<model> RAPIDCODE_SMOKE_STT=<model> npm run smoke
```

`RAPIDCODE_SMOKE_VIDEO=<model>` and `RAPIDCODE_SMOKE_VOICE=1` add video and voice. Use a key with a low spend limit.
