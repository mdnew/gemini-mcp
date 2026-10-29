#!/usr/bin/env node
// Zero-dependency MCP server exposing a `generate_image` tool backed by Google's
// Gemini image model (gemini-3-pro-image, aka "Nano Banana Pro").
//
// Portable: makes NO assumptions about the repo it's used from. Style reference
// images and the output base directory are supplied per-project via env vars in
// that project's .mcp.json (see README).
//
// Speaks the MCP stdio transport: newline-delimited JSON-RPC 2.0 on stdin/stdout.
// stdout is reserved for protocol messages ONLY — all diagnostics go to stderr.
//
// Requires: GEMINI_API_KEY (or GOOGLE_API_KEY) in the environment. Node 18+.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve, isAbsolute, extname } from "node:path";

const MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-3-pro-image";
const API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;

// Where relative output_path / reference_images resolve. A project's .mcp.json
// sets IMAGE_OUTPUT_BASE to its own root so paths are stable regardless of cwd.
const OUTPUT_BASE = process.env.IMAGE_OUTPUT_BASE || process.cwd();

// Default style refs: comma-separated absolute (or OUTPUT_BASE-relative) paths.
const DEFAULT_STYLE_REFS = (process.env.STYLE_REFS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// Always enforce full-bleed framing that matches the requested aspect ratio.
// Projects can append brand text via STYLE_SUFFIX.
function framingSuffix(aspectRatio) {
  const [w, h] = aspectRatio.split(":").map(Number);
  const shape = !(w > 0 && h > 0) || w === h ? "Square" : w > h ? "Landscape" : "Portrait";
  return (
    ` ${shape} ${aspectRatio} composition, framed for that canvas. Fill the entire canvas ` +
    "edge to edge — no letterboxing, no borders, no white padding bands." +
    (process.env.STYLE_SUFFIX ? " " + process.env.STYLE_SUFFIX : "")
  );
}

function log(...args) {
  process.stderr.write(args.map(String).join(" ") + "\n");
}

function mimeFromExt(path) {
  const e = extname(path).toLowerCase();
  if (e === ".jpg" || e === ".jpeg") return "image/jpeg";
  if (e === ".webp") return "image/webp";
  return "image/png";
}

function resolveBasePath(p) {
  return isAbsolute(p) ? p : resolve(OUTPUT_BASE, p);
}

async function callGemini(prompt, referenceImages, aspectRatio) {
  if (!API_KEY) {
    throw new Error(
      "GEMINI_API_KEY (or GOOGLE_API_KEY) is not set. Export it in the shell that " +
        "launches Claude Code / VS Code."
    );
  }

  const parts = [];
  for (const ref of referenceImages) {
    const abs = resolveBasePath(ref);
    if (!existsSync(abs)) throw new Error(`Reference image not found: ${abs}`);
    const buf = await readFile(abs);
    parts.push({ inline_data: { mime_type: mimeFromExt(abs), data: buf.toString("base64") } });
  }
  parts.push({ text: prompt + framingSuffix(aspectRatio) });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
  const baseBody = {
    contents: [{ role: "user", parts }],
    generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
  };

  async function post(body) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": API_KEY },
      body: JSON.stringify(body),
    });
    return { ok: res.ok, status: res.status, text: await res.text() };
  }

  // Newer API versions accept generationConfig.imageConfig.aspectRatio; older
  // ones reject it with a 400 — retry without it in that case.
  let attempt = await post({
    ...baseBody,
    generationConfig: { ...baseBody.generationConfig, imageConfig: { aspectRatio } },
  });
  if (!attempt.ok && attempt.status === 400) {
    log(`imageConfig rejected (400), retrying without aspectRatio: ${attempt.text.slice(0, 300)}`);
    attempt = await post(baseBody);
  }
  if (!attempt.ok) throw new Error(`Gemini API error ${attempt.status}: ${attempt.text.slice(0, 800)}`);

  const data = JSON.parse(attempt.text);
  const candParts = data?.candidates?.[0]?.content?.parts || [];
  const imgPart = candParts.find((p) => p.inlineData || p.inline_data);
  if (!imgPart) {
    const textPart = candParts.find((p) => p.text)?.text || "(no text returned)";
    throw new Error(`No image in response. Model said: ${textPart.slice(0, 400)}`);
  }
  const inline = imgPart.inlineData || imgPart.inline_data;
  return Buffer.from(inline.data, "base64");
}

async function generateImage(argsObj) {
  const { prompt, output_path, reference_images, aspect_ratio } = argsObj || {};
  if (!prompt || typeof prompt !== "string") throw new Error("`prompt` (string) is required.");
  if (!output_path || typeof output_path !== "string")
    throw new Error("`output_path` (string) is required.");

  const refs = Array.isArray(reference_images) && reference_images.length
    ? reference_images
    : DEFAULT_STYLE_REFS;
  const png = await callGemini(prompt, refs, aspect_ratio || "1:1");
  const outAbs = resolveBasePath(output_path);
  await mkdir(dirname(outAbs), { recursive: true });
  await writeFile(outAbs, png);
  return outAbs;
}

// ---------------------------------------------------------------------------
// MCP stdio protocol (JSON-RPC 2.0, newline-delimited)
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    name: "generate_image",
    description:
      "Generate an image with Gemini and save it as a PNG. Conditions on style reference " +
      "images (project default or explicitly passed) and enforces a full-bleed composition " +
      "framed for the requested aspect ratio. Provide a full creative prompt; framing directives are appended automatically.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description:
            "Full creative description of the image (scene, figures, colors, mood). Do not " +
            "include aspect-ratio instructions — those are added automatically.",
        },
        output_path: {
          type: "string",
          description: "Where to save the PNG. Relative paths resolve against the project's IMAGE_OUTPUT_BASE.",
        },
        reference_images: {
          type: "array",
          items: { type: "string" },
          description: "Optional style reference image paths. Defaults to the project's STYLE_REFS.",
        },
        aspect_ratio: { type: "string", description: "Optional aspect ratio (default '1:1')." },
      },
      required: ["prompt", "output_path"],
    },
  },
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}
function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}
function replyError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;

  switch (method) {
    case "initialize":
      reply(id, {
        protocolVersion: params?.protocolVersion || "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "gemini-image", version: "0.1.0" },
      });
      return;
    case "notifications/initialized":
      return;
    case "ping":
      if (isRequest) reply(id, {});
      return;
    case "tools/list":
      reply(id, { tools: TOOLS });
      return;
    case "tools/call": {
      const name = params?.name;
      if (name !== "generate_image") {
        replyError(id, -32602, `Unknown tool: ${name}`);
        return;
      }
      try {
        const savedTo = await generateImage(params?.arguments || {});
        reply(id, { content: [{ type: "text", text: `Image saved to ${savedTo}` }] });
      } catch (err) {
        reply(id, {
          content: [{ type: "text", text: `Image generation failed: ${err.message}` }],
          isError: true,
        });
      }
      return;
    }
    default:
      if (isRequest) replyError(id, -32601, `Method not found: ${method}`);
      return;
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      log(`Failed to parse line: ${line.slice(0, 200)}`);
      continue;
    }
    handle(msg).catch((e) => log(`Handler error: ${e.stack || e}`));
  }
});
process.stdin.on("end", () => process.exit(0));
log(
  `gemini-image MCP ready (model=${MODEL}, outputBase=${OUTPUT_BASE}, ` +
    `styleRefs=${DEFAULT_STYLE_REFS.length}, key=${API_KEY ? "set" : "MISSING"})`
);
