# 04. Model switching and modalities

## The idea

The prompt line always reflects one **current model**. Its `kind` decides what typing a prompt does. `/model` changes it at any time. One-shot commands run another kind without changing the current model.

| Kind | Approx. size of live catalog | Typing a prompt does | Output |
| --- | --- | --- | --- |
| `chat` | about 730 | agent turn with tools | streamed text, file edits |
| `image` | 67 | `POST /images/generations` | PNG/JPEG/WEBP saved and opened |
| `tts` | 32 | `POST /audio/speech` | audio saved and opened |
| `stt` | 19 | treats input as an audio file path, `POST /audio/transcriptions` | transcript printed |
| `translate` | 1 | `POST /translate` (`hi-IN Hello` syntax) | translated text |
| `video` | 9 | `POST /videos/generations` then poll | MP4 saved and opened |

Counts are read live from the catalog; they are not hard-coded.

## Picker

`/model` with no argument asks for a search string. Matching is token-AND over `id kind provider`. Results are numbered; the user types a number, refines the search, or cancels.

Examples
- `/model sonnet` single match selects immediately
- `/model image flux` lists image models with "flux"
- `/model google/gemma-4-31b-it:free` exact id, free variant resolved when the model advertises `variants: ["free"]`
- `/model rapidrouter/auto` router picks per prompt
- `/model @preset/support-triage` preset
- `/models video` list a kind

Unknown ids that look like `vendor/model` are accepted with a warning and treated as chat, so brand-new models work before the catalog cache refreshes.

## Switching semantics

| From | To | History | Notes |
| --- | --- | --- | --- |
| chat | chat | kept | tool calls from the old model stay valid; thought signatures preserved |
| chat | media | kept, not sent | media modes do not consume chat history |
| media | chat | resumes where chat left off | `/chat` returns to the last chat model |
| any | any | cost ledger continues | totals are per session, per kind |

Context-window check on a chat switch: if the history exceeds 80 percent of the new model's window, offer to compact first or enable `middle-out`.

Defaults per kind are remembered in config, so `/image a hornbill` after earlier choosing an image model reuses it.

## Modality handlers

Each handler implements:

```ts
interface Handler {
  kind: Kind
  run(client: Client, model: string, input: string, opts: Opts, signal: AbortSignal): Promise<{ cost: number; files: string[] }>
}
```

Shared rules
- Outputs go under `rapidcode-output/` in the current directory, named `<kind>-<ISO time>[-n].<ext>`. The extension comes from magic bytes, not from the server.
- Remote URLs (video, some images) must be `https`, are downloaded with a size cap (default 500 MB for video, 50 MB otherwise) and a content-type allow-list.
- Opening files uses the OS default viewer through a detached process and can be disabled (`--no-open`).
- Cost is printed after every call and added to the ledger; a failure prints the provider error and states that nothing was billed when that is documented to be true.

Per kind
- **image:** `n` defaults to 1. Edit flow: `/image --edit photo.png make the sky a sunset`, the file is sent as a data URL (PNG, JPEG, WEBP, under 8 MB). Edit-capable models are listed in the docs; the picker flags them.
- **tts:** voice and language flags (`--voice`, `--lang`); Sarvam defaults to `hi-IN`. Billed per character, so show the character count before sending long text.
- **stt:** accept wav and mp3; warn when the file is over the provider limit. Duration billing is reported as returned.
- **translate:** `hi-IN` style target prefix, default `hi-IN`, source auto.
- **video:** show a confirmation including the model and "billed when render starts". Poll every 5 s, give up after 15 min but print the id so `/video --resume <id>` can continue; polling is free.
- **voice (`/voice`):** one call that transcribes a file, runs a chat model and speaks the reply (`/voice/chat`); shows the three stage costs.

## Attachments in chat mode

`@path` in a chat prompt inlines a text file, attaches an image as `image_url` when the model has `capabilities.vision`, and attaches a PDF as a `file` part (native on Google and Anthropic models, text extraction elsewhere; capped at 20 MB). Audio attaches as `input_audio` (wav, mp3). Video links attach only on Google models; other models get a clear refusal before the request.

## Catalog cache

`~/.rapidcode/catalog.json` stores both lists with a fetch time. Start-up reads the cache immediately and refreshes in the background when older than 6 hours (Rapid Router checks for new models every 6 hours). `/models --refresh` forces a reload. A failed refresh never blocks use.
