# OpenAI Images for bb

[Installation](#installation) · [User interface](#user-interface) · [Agent interface](#agent-interface) · [Compatibility and data](#compatibility-and-data) · [License](#license)

One tool, `openai_images`, handles generation and editing across all harnesses that support bb agent tools. No harness-specific extensions required.

**Full feature parity with the [OpenAI Images API](https://developers.openai.com/api/docs/guides/image-generation) for generation and editing as of December 15, 2026**, except as noted below:

- Text-to-image generation and multiple variations of a single prompt.
- Image editing with local references, masks or markup overlays.
- Model, size, quality and planning effort selection.
- Transparent backgrounds for PNG and WebP, compression settings for JPEG and WebP.
- PNG, JPEG and WebP output, plus GIF and SVG where the model and project support them.

**Exceptions:** Streaming previews (`stream`, `partial_images`) and remote image inputs (`image_url`, `file_id`) are not supported. Edits use local files.


## Installation

```sh
bb plugin install git:https://github.com/shkrabov/bb-plugins.git --plugin openai-images
```

In **Settings → Plugins → OpenAI Images**, enter your [OpenAI API key](https://platform.openai.com/api-keys) and click **Save**.


## User interface

### Result cards

The agent can show the image and its prompt together in a reply. Long prompts expand in place. Hover over the card to copy the prompt or a PNG preview. The original file keeps its format.

![Headphones with a collapsed prompt in a result card](screenshots/headphones.webp)

Variations of the same prompt appear in a grid.

![Four variations of a table lamp in one card](screenshots/lamps.webp)

A batch with different prompts gets one card per job. These four devices share a single reference image.

![A camera, handheld console, radio and music player, each with its own prompt](screenshots/series.webp)

### Gallery

Clicking a preview opens the full image in bb’s gallery. You can move between images in the same batch, even across separate cards.

![Headphones in the bb image viewer](screenshots/gallery.webp)

### Generation progress

A timer appears above the composer when the plugin sends a request. If you come back to the thread later, you can see how long the job has been running and how many images are ready.

![One of two images ready after 18 seconds](screenshots/session-done.webp)

If the agent starts another generation while the first is running, the counter includes both and the timer keeps counting from the first request.

### Paid requests

By default, the plugin shows you the request before sending it to OpenAI. For a batch, you can review each prompt and approve all jobs together.

![Two paid requests awaiting approval](screenshots/batch-approval.webp)

**Generate** approves only the current request or batch. The menu beside it lets you allow future requests in this thread or turn off confirmations across all threads.

![Generate once, Allow for this thread and Always allow](screenshots/menu.webp)

### Settings

![OpenAI Images settings on a fresh install](screenshots/settings.webp)

The model and save location are preferences. The agent receives both along with the tool. If the agent omits either value, the plugin uses your preference.

Drafts can stay in thread storage. Project files go to `output/imagegen/`. The agent can also specify a different local folder.

Unlike the model and save location, the confirmation policy cannot be overridden by an argument to `openai_images`.


## Agent interface

The plugin registers a single tool, `openai_images`, through the bb Plugin SDK. Depending on the provider, bb exposes it directly or through its built-in MCP bridge. The conversation model and image model are independent.

- **Compact schema.** Generation and editing share the same fields. Shared defaults cover common settings without duplicating the full job schema.
- **One tool call per batch.** The agent can request multiple variations of each prompt. Shared parameters and reference paths are specified once. Each job specifies its action and any overrides.
- **Compact response.** The agent receives file paths, metadata and API usage. A short `::openai-image` directive renders the card without putting Base64 image data into the model’s context.
- **Ordered results.** Requests run in parallel, but results follow the input order. The agent can match saved files and failures to jobs by index.

### Tool contract

`n` sets the number of variations of one prompt in a single API request (1–10, or 1 for SVG). `requests` groups independent API requests into a batch. Each can have its own `n`.

Every call uses a nonempty `requests` array, even for one job. Each job specifies its own `action` and can override shared `defaults` for this call. Overrides replace values, including the entire `images` array. After merging, every job needs a `prompt`. An `edit` also needs `images` with local file paths.

<details>
<summary>Schema and examples</summary>

#### Core parameters

`save_to` accepts `thread`, `project` (`output/imagegen`), or an explicit local directory such as `./icons`, `assets/icons` or an absolute path. Relative paths start at the workspace. Use `./project` for a literal folder named `project`. Omit `model` and `save_to` to use your preferences.

Simplified call signature. See the [full JSON Schema](openai_images.schema.json).

```ts
type Job = {
  action: 'generate' | 'edit'
  prompt?: string
  images?: string[]
  mask?: string
  markup?: string
  model?: string
  size?: string
  quality?: 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  n?: number
  background?: 'auto' | 'transparent' | 'opaque'
  output_format?: 'png' | 'webp' | 'jpeg' | 'gif' | 'svg'
  output_compression?: number
  save_to?: string
}

type ImageRequest = {
  defaults?: Pick<Job, 'prompt' | 'images' | 'model' | 'size' | 'quality' |
    'n' | 'background' | 'output_format' | 'save_to'>
  requests: Job[]
}
```

#### Variations of one prompt

```json
{
  "requests": [{
    "action": "generate",
    "prompt": "A sculptural table lamp in satin aluminium and translucent amber glass.",
    "n": 4
  }]
}
```

#### Different prompts with a shared reference

```json
{
  "defaults": {
    "images": ["synthesizer.png"],
    "quality": "high",
    "size": "2048x2048"
  },
  "requests": [
    {"action": "edit", "prompt": "Design a matching compact camera."},
    {"action": "edit", "prompt": "Design a matching pocket radio."},
    {"action": "edit", "prompt": "Design a matching handheld game console."}
  ]
}
```

#### One prompt with different settings

```json
{
  "defaults": {"prompt": "An editorial product photograph of amber headphones."},
  "requests": [
    {"action": "generate", "size": "1024x1024", "output_format": "png"},
    {"action": "generate", "size": "1536x1024", "output_format": "webp"}
  ]
}
```

</details>

### Tool response

After execution, `results` contains one entry per job, in input order. Each entry has a zero-based job `index`, `status` (`succeeded`, `partial` or `failed`), `requested` and `saved` counts, and an `ok` flag. `billing` distinguishes `not_sent` from `may_be_billed`; it does not confirm a charge. Validation or approval failures before execution return a single error with `billing: "not_sent"`. Within a job, `files[].index` and `errors[].index` refer to the original image positions, also starting at zero.

`ok: false` can still mean some images were saved. For example, if the second of two variations fails, `files` contains the first image at index `0` and `errors` describes the failure at index `1`. Check the saved files before considering another paid request.

<details>
<summary>Example response for a single image</summary>

```json
{
  "ok": true,
  "results": [{
    "index": 0,
    "ok": true,
    "status": "succeeded",
    "requested": 1,
    "saved": 1,
    "billing": "may_be_billed",
    "files": [{
      "index": 0,
      "path": "/project/output/imagegen/image.png",
      "format": "png",
      "width": 2048,
      "height": 2048,
      "bytes": 4729184
    }],
    "usage": {"input_tokens": 283, "output_tokens": 3568}
  }],
  "directive": "::openai-image{id=\"…\"}",
  "directive_note": "To render the gallery card, output the exact directive on its own line without code fences."
}
```

</details>

### Execution and errors

Before the first paid request, the plugin validates the batch and reads the input files. If a reference changes on disk while you review the request, the plugin sends the version it prepared before approval.

If part of a batch fails, the agent still receives the successful results. If a card cannot be created, the saved files remain available at the returned paths. The plugin never automatically retries paid requests.


## Compatibility and data

- Requires bb 0.52 or later and a provider that supports bb agent tools. The thread’s workspace must be on the same machine as the bb server.
- bb stores the key in its native secret storage. The plugin does not return the saved key to the agent. When upgrading from 0.3, the original `openai-images.json` is kept for rollback. After verifying the migration, securely remove that file from the plugin’s files directory to delete the extra copy of your key.
- Prompts and selected input images go directly to OpenAI. Local paths are not restricted to the project folder. The plugin runs with the permissions of the bb server user.
- Cards store prompts, absolute file paths, hashes and metadata in plugin storage without automatic expiry. They do not store copies of the images. Deleting or replacing the original file makes its preview unavailable.
- Cancelling on the approval card prevents the request from being sent. Once sent, a request may still incur charges even if the thread stops or the request times out.


## License

[MIT](LICENSE)
