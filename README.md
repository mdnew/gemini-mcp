# gemini-image-mcp

A tiny, **zero-dependency** [MCP](https://modelcontextprotocol.io) server that gives
Claude Code (or any MCP client) a `generate_image` tool backed by Google's Gemini
image model (`gemini-3-pro-image`, aka "Nano Banana Pro").

It's **portable** — it makes no assumptions about the repo it's used from. Each
project supplies its own style reference images and output location via env vars in
that project's `.mcp.json`. Clone it on any machine, point projects at it, done.

## Requirements

- Node 18+ (uses global `fetch`). No `npm install` needed — zero dependencies.
- A Google AI Studio API key: https://aistudio.google.com/apikey
  (image generation may require a **billing-enabled** Google project).

## Install on a new machine

```sh
git clone git@github.com:mdnew/gemini-mcp.git ~/code/matt/gemini-mcp
export GEMINI_API_KEY="your-key"   # add to ~/.zshrc so it persists
```

That's it. Then register it in whichever project(s) should use it.

## Wire it into a project

Add a `.mcp.json` at the project root (checked in, so teammates get it too). The
API key is read from the environment via `${GEMINI_API_KEY}` and never committed:

```json
{
  "mcpServers": {
    "gemini-image": {
      "command": "node",
      "args": ["/Users/you/code/matt/gemini-mcp/server.mjs"],
      "env": {
        "GEMINI_API_KEY": "${GEMINI_API_KEY}",
        "IMAGE_OUTPUT_BASE": "${workspaceFolder}",
        "STYLE_REFS": ".claude/reference-images/ref-a.png,.claude/reference-images/ref-b.png",
        "STYLE_SUFFIX": "Match the flat-vector illustration style of the reference images."
      }
    }
  }
}
```

Claude Code will prompt you to trust the project server the first time. Verify with
`claude mcp list`, or `/mcp` in an interactive session.

> Note: `args` needs an **absolute** path to `server.mjs`. If your clone location
> differs per machine, keep the repo at the same path everywhere, or register the
> server at Claude **user scope** with a machine-specific path instead of committing
> it in `.mcp.json`.

## Configuration (env)

| variable             | required | purpose                                                                             |
| -------------------- | -------- | ----------------------------------------------------------------------------------- |
| `GEMINI_API_KEY`     | yes      | Google AI Studio key (`GOOGLE_API_KEY` also accepted).                              |
| `IMAGE_OUTPUT_BASE`  | no       | Base dir for relative `output_path` / `reference_images`. Defaults to `cwd`.        |
| `STYLE_REFS`         | no       | Comma-separated default style reference image paths (absolute or base-relative).    |
| `STYLE_SUFFIX`       | no       | Extra text appended to every prompt (e.g. brand style instructions).                |
| `GEMINI_IMAGE_MODEL` | no       | Override the model id (default `gemini-3-pro-image`).                                 |

## Tool: `generate_image`

| field              | required | notes                                                            |
| ------------------ | -------- | ---------------------------------------------------------------- |
| `prompt`           | yes      | Full creative description. Framing for `aspect_ratio` is appended automatically. |
| `output_path`      | yes      | Relative paths resolve against `IMAGE_OUTPUT_BASE`.              |
| `reference_images` | no       | Defaults to `STYLE_REFS`.                                        |
| `aspect_ratio`     | no       | Defaults to `1:1`.                                              |

## Test the handshake (no key needed)

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | node server.mjs
```

## Troubleshooting

- **`key=MISSING` in stderr** — `GEMINI_API_KEY` wasn't visible to the process.
  Confirm it's exported in the shell your editor was launched from.
- **400 on generation** — the server auto-retries without `imageConfig.aspectRatio`
  (older API versions reject it). Persistent 400s are surfaced verbatim.
