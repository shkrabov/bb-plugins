/**
 * Minimal, local-only adapter for the official OpenAI Images API
 * (POST /v1/images/generations as JSON, POST /v1/images/edits as multipart).
 *
 * Contract notes (see /tmp/openai-images-openapi-check.json):
 * - non-streaming only; `stream` / `partial_images` are rejected, never sent;
 * - deprecated parameters (`response_format`, `style`, `user`) are never sent;
 * - inputs are local files only: no image_url, no file_id, no OAuth;
 * - the response is always JSON with `data[].b64_json` (no URL downloads).
 */

import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export const DEFAULT_MODEL = "gpt-image-2.6-sunburst";
export const DEFAULT_OUTPUT_DIR = "output/imagegen";
export const OFFICIAL_BASE_URL = "https://api.openai.com/v1";
export const MAX_INPUT_IMAGES = 16;
export const MAX_INPUT_IMAGE_BYTES = 50 * 1024 * 1024;
export const MAX_MASK_BYTES = 4 * 1024 * 1024;
export const MAX_RESPONSE_BYTES = 256 * 1024 * 1024;
export const MAX_ERROR_BYTES = 64 * 1024;
export const DEFAULT_TIMEOUT_MS = 300_000;

export type ImageFormat = "png" | "jpeg" | "webp" | "gif" | "svg";

export interface ImagesConfig {
	apiKey: string;
	model?: string;
	outputDir?: string;
	timeoutMs?: number;
}

export interface ImagesContext {
	inputCache?: InputCache;
	cwd: string;
	beforeSend?: (fields: Record<string, unknown>, files: string[], directory: string) => Promise<void>;
	signal?: AbortSignal;
}

export interface SavedImage {
	index: number;
	path: string;
	format: ImageFormat;
	bytes: number;
	width?: number;
	height?: number;
}

export interface ImagesResult {
	files: SavedImage[];
	usage?: unknown;
	svg_usage?: unknown;
	errors?: { index: number; error: string }[];
	error?: string;
	warnings?: string[];
	requestId?: string;
}

interface Detected {
	format: ImageFormat;
	width?: number;
	height?: number;
}

interface EditInputs {
	images: LoadedInput[];
	mask?: LoadedInput;
	markup?: LoadedInput;
}

export type InputCache = Map<string, LoadedInput>;

interface LoadedInput extends Detected {
	alpha: boolean;
	path: string;
	file: File;
}

const FORMATS: ImageFormat[] = ["png", "jpeg", "webp", "gif", "svg"];
const INPUT_FORMATS: ImageFormat[] = ["png", "jpeg", "webp"];
const EXTENSIONS: Record<ImageFormat, string> = {
	png: "png",
	jpeg: "jpg",
	webp: "webp",
	gif: "gif",
	svg: "svg",
};
const MIME: Record<ImageFormat, string> = {
	png: "image/png",
	jpeg: "image/jpeg",
	webp: "image/webp",
	gif: "image/gif",
	svg: "image/svg+xml",
};

const COMMON_PARAMS = [
	"model",
	"prompt",
	"n",
	"size",
	"quality",
	"background",
	"output_format",
	"output_compression",
	"moderation",
	"safety_identifier",
	"complexity",
	"frame_count",
	"frame_duration_ms",
	"svg",
] as const;
const EDIT_ONLY_PARAMS = ["input_fidelity"] as const;
const LOCAL_ONLY = new Set([
	"action",
	"images",
	"mask",
	"markup",
	"metadata",
	"save_metadata",
	"preview",
	"output_dir",
]);
const DEPRECATED = new Set(["response_format", "style", "user"]);

/** Runs one generate/edit request and stores the returned originals as-is. */
export async function runImages(
	args: Record<string, any>,
	config: ImagesConfig,
	context: ImagesContext,
	fetcher: typeof fetch = fetch,
): Promise<ImagesResult> {
	const send = await prepareImages(args, config, context, fetcher);
	const result = await send();
	if (!result.files.length) throw Object.assign(new Error(result.errors?.[0]?.error), { result });
	return result;
}

/** Freeze the exact bytes for each job before a shared approval. */
export async function prepareImages(
	args: Record<string, any>,
	config: ImagesConfig,
	context: ImagesContext,
	fetcher: typeof fetch = fetch,
): Promise<() => Promise<ImagesResult>> {
	if (!args || typeof args !== "object" || Array.isArray(args)) {
		throw new Error("imagegen: args must be an object");
	}
	if (args.action !== "generate" && args.action !== "edit") {
		throw new Error('imagegen: args.action must be "generate" or "edit"');
	}
	const action: "generate" | "edit" = args.action;
	const apiKey = typeof config?.apiKey === "string" ? config.apiKey.trim() : "";
	if (!apiKey) throw new Error("imagegen: missing OpenAI API key");
	if (!context || typeof context.cwd !== "string" || !context.cwd) {
		throw new Error("imagegen: context.cwd is required");
	}
	if (typeof fetcher !== "function") {
		throw new Error("imagegen: fetch implementation is required");
	}

	const cwd = resolve(localPath(context.cwd));
	const warnings: string[] = [];
	const timeoutMs =
		Number.isFinite(config.timeoutMs) && (config.timeoutMs as number) > 0
			? (config.timeoutMs as number)
			: DEFAULT_TIMEOUT_MS;

	forbidStreaming(args);
	abortIfRequested(context.signal, false);
	const params = collectParams(action, args, config, warnings);

	const inputs: EditInputs =
		action === "edit"
			? await loadEditInputs(args, cwd, params, context.inputCache ?? new Map())
			: { images: [] };

	const outputDir = resolve(cwd, resolveOutputDir(args.output_dir, config.outputDir));
	const url =
		OFFICIAL_BASE_URL +
		(action === "generate" ? "/images/generations" : "/images/edits");

	const headers: Record<string, string> = {
		authorization: `Bearer ${apiKey}`,
	};
	let body: string | FormData;
	if (action === "generate") {
		headers["content-type"] = "application/json";
		body = JSON.stringify(params.fields);
	} else {
		body = buildEditForm(params.fields, inputs);
	}

	abortIfRequested(context.signal, false);

	// Freeze the actual body before approval; never re-read an approved input path.
	await context.beforeSend?.(params.fields, [
		...inputs.images.map(image => image.path),
		...(inputs.mask ? ['Mask: ' + inputs.mask.path] : []),
		...(inputs.markup ? ['Markup: ' + inputs.markup.path] : []),
	], outputDir);
	abortIfRequested(context.signal, false);

	return async () => {
		abortIfRequested(context.signal, false);
		const controller = new AbortController();
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
		}, timeoutMs);
		const onExternalAbort = () => controller.abort();
		if (context.signal) {
			if (context.signal.aborted) {
				clearTimeout(timer);
				throw cancelledError(timedOut, timeoutMs);
			}
			context.signal.addEventListener("abort", onExternalAbort, { once: true });
		}

		let response: Response;
		let raw: Buffer;
		try {
			try {
				response = await fetcher(url, {
					method: "POST",
					headers,
					body,
					redirect: "error",
					signal: controller.signal,
				});
			} catch (err) {
				if (controller.signal.aborted) throw cancelledError(timedOut, timeoutMs);
				throw sanitizeError(err, [apiKey, String(params.echo.prompt ?? "")]);
			}
			if (!response || typeof response.status !== "number") {
				throw new Error("imagegen: invalid fetch response");
			}
			const requestId = response.headers?.get?.("x-request-id") ?? undefined;
			if (response.status !== 200) {
				const detail = await readErrorDetail(response, [apiKey, String(params.echo.prompt ?? "")]);
				throw httpError(response.status, detail, requestId);
			}
			const contentType = (response.headers?.get?.("content-type") ?? "").toLowerCase();
			if (contentType.includes("text/event-stream")) {
				throw new Error(
					"imagegen: server returned a streaming response; streaming is not supported",
				);
			}
			try {
				raw = await readBodyBounded(response, MAX_RESPONSE_BYTES);
			} catch (err) {
				if (controller.signal.aborted) throw cancelledError(timedOut, timeoutMs);
				if (err instanceof Error && err.message.startsWith("imagegen: ")) throw err;
				throw new Error("imagegen: could not read the response body");
			}
			// A cancelled call must not write partial results to disk.
			abortIfRequested(context.signal, timedOut, timeoutMs);
			const persisted = await persistResponse(raw, {
				cwd,
				count: Number(params.fields.n),
				outputDir,
				expectedFormat: params.outputFormat,
				warnings,
				metadata: params.metadata,
				request: params.echo,
			});
			return {
				...persisted,
				warnings: warnings.length ? warnings : undefined,
				requestId,
			};
		} finally {
			clearTimeout(timer);
			if (context.signal) {
				context.signal.removeEventListener("abort", onExternalAbort);
			}
		}
	};
}

export function localPath(value: string, windows = process.platform === "win32"): string {
	const drive = windows && /^[a-z]:[\\/](?![\\/])/i.test(value);
	if (!value || value !== value.trim() || /[\x00-\x1f]/.test(value) ||
		/^[\\/]{2}/.test(value) || (!drive && /^[a-z][a-z0-9+.-]*:/i.test(value)) ||
		(windows && (value.slice(drive ? 2 : 0).includes(":") || /^[\\/]/.test(value)))) {
		throw new Error("Expected a local filesystem path, not a URL, UNC or ambiguous path.");
	}
	return value;
}
function resolveOutputDir(fromArgs: unknown, fromConfig: unknown): string {
	if (fromArgs !== undefined && fromArgs !== null) {
		if (typeof fromArgs !== "string" || !fromArgs.trim()) {
			throw new Error("imagegen: output_dir must be a non-empty string");
		}
		return localPath(fromArgs);
	}
	if (fromConfig !== undefined && fromConfig !== null && fromConfig !== "") {
		if (typeof fromConfig !== "string" || !fromConfig.trim()) {
			throw new Error("imagegen: outputDir must be a non-empty string");
		}
		return localPath(fromConfig);
	}
	return DEFAULT_OUTPUT_DIR;
}

function abortIfRequested(
	signal: AbortSignal | undefined,
	timedOut: boolean,
	timeoutMs = DEFAULT_TIMEOUT_MS,
): void {
	if (timedOut) throw cancelledError(true, timeoutMs);
	if (signal?.aborted) throw cancelledError(false, timeoutMs);
}

function forbidStreaming(args: Record<string, any>): void {
	if (args.stream === true) {
		throw new Error("imagegen: streaming responses are not supported");
	}
	if (args.partial_images !== undefined && args.partial_images !== null) {
		if (args.partial_images !== 0) {
			throw new Error("imagegen: partial images require streaming and are not supported");
		}
	}
}

// Only IDs with completed shutdowns in the OpenAI deprecations table.
const retiredModels = new Set([
	"dall-e-2", "dall-e-3", "gpt-image-1", "gpt-image-1-mini",
	"gpt-image-1.5", "gpt-image-1.5-2025-12-16", "chatgpt-image-latest",
]);
// Limit these checks to models with documented custom raster dimensions.
const customRasterModels = new Set([
	"gpt-image-2", "gpt-image-2-2026-04-21",
	"gpt-image-2.5-sunburst", "gpt-image-2.5-sunburst-2026-09-08",
	"gpt-image-2.5-flare", "gpt-image-2.5-flare-2026-09-08",
	"gpt-image-2.6-sunburst", "gpt-image-2.6-flare",
]);

function validateSize(size: unknown, model: string, format: ImageFormat): void {
	if (size === undefined || size === null || size === "auto") return;
	if (format === "gif") {
		if (typeof size !== "string" || !/^\d+x\d+$/.test(size) ||
			!size.split("x").every(side => Number.isSafeInteger(Number(side)) && Number(side) > 0 && Number(side) % 16 === 0)) {
			throw new Error("imagegen: GIF size must be auto or WIDTHxHEIGHT with positive multiples of 16");
		}
		return;
	}
	if (typeof size !== "string" || !/^\d{2,5}x\d{2,5}$/.test(size)) {
		throw new Error("imagegen: size must be auto or WIDTHxHEIGHT");
	}
	if (format === "svg" || !customRasterModels.has(model)) return;
	const [width, height] = size.split("x").map(Number);
	const longest = Math.max(width, height);
	const pixels = width * height;
	let reason: string;
	if (!width || !height || width % 16 || height % 16) reason = "both sides must be positive multiples of 16";
	else if (longest > 3840) reason = "neither side may exceed 3840 px";
	else if (longest > 3 * Math.min(width, height)) reason = "aspect ratio must not exceed 3:1 in either orientation";
	else if (pixels < 655360 || pixels > 8294400) reason = "area must be 655360–8294400 pixels";
	else return;
	throw new Error(`imagegen: invalid size ${size} for ${model}: ${reason}. Use auto or e.g. 1024x1024.`);
}

function collectParams(
	action: "generate" | "edit",
	args: Record<string, any>,
	config: ImagesConfig,
	warnings: string[],
): {
	fields: Record<string, unknown>;
	outputFormat: ImageFormat;
	metadata: boolean;
	echo: Record<string, unknown>;
} {
	const prompt = args.prompt;
	if (typeof prompt !== "string" || !prompt.trim()) {
		throw new Error("imagegen: prompt is required");
	}
	if (prompt.length > 32_000) {
		throw new Error("imagegen: prompt exceeds 32000 characters");
	}
	const model =
		typeof args.model === "string" && args.model.trim()
			? args.model.trim()
			: config.model && config.model.trim()
				? config.model.trim()
				: DEFAULT_MODEL;

	if (retiredModels.has(model)) throw new Error("imagegen: model shut down; choose a current GPT Image model");
	if (model === "gpt-image-2" || model === "gpt-image-2-2026-04-21") {
		if (args.quality === "xhigh" || args.quality === "max") throw new Error("imagegen: gpt-image-2 quality must be auto, low, medium or high");
		if (args.input_fidelity !== undefined) throw new Error("imagegen: omit input_fidelity for gpt-image-2; high fidelity is automatic");
	}
	const svg = normalizeSvg(args.svg);
	const outputFormat = normalizeFormat(args.output_format);
	const n = args.n === undefined || args.n === null ? 1 : args.n;
	if (!Number.isInteger(n) || n < 1 || n > 10) {
		throw new Error("imagegen: n must be an integer between 1 and 10");
	}

	if (svg && outputFormat !== "svg") {
		throw new Error("imagegen: svg requires output_format=svg");
	}
	if (action === "generate" && args.mask !== undefined) {
		throw new Error("imagegen: mask is only supported for edits");
	}
	if (action === "generate" && args.markup !== undefined) {
		throw new Error("imagegen: markup is only supported for edits");
	}
	if (action === "generate" && args.images !== undefined) {
		throw new Error("imagegen: images are only supported for edits");
	}
	if (outputFormat === "svg") {
		if (n !== 1) throw new Error("imagegen: SVG output requires n=1");
		if (svg && !svg.model) {
			throw new Error("imagegen: svg.model is required when svg is provided");
		}
	}
	if (outputFormat === "gif") {
		if (action === "edit" && (args.mask !== undefined || args.markup !== undefined)) {
			throw new Error("imagegen: GIF output does not support mask or markup");
		}
		if (args.output_compression !== undefined) {
			throw new Error("imagegen: GIF output does not support output_compression");
		}
	}

	if (args.output_compression !== undefined && args.output_compression !== null) {
		const c = args.output_compression;
		if (!Number.isInteger(c) || c < 0 || c > 100) {
			throw new Error("imagegen: output_compression must be an integer 0..100");
		}
		if (outputFormat !== "jpeg" && outputFormat !== "webp") {
			throw new Error("imagegen: output_compression requires output_format jpeg or webp");
		}
	}
	if (args.background === "transparent") {
		if (outputFormat !== "png" && outputFormat !== "webp") {
			throw new Error("imagegen: transparent background requires png or webp output");
		}
	}
	if (args.frame_count !== undefined && args.frame_count !== null) {
		if (outputFormat !== "gif") throw new Error("imagegen: frame_count requires output_format gif");
		const c = args.frame_count;
		if (!Number.isInteger(c) || c < 2 || c > 16) {
			throw new Error("imagegen: frame_count must be an integer 2..16");
		}
	}
	if (args.frame_duration_ms !== undefined && args.frame_duration_ms !== null) {
		if (outputFormat !== "gif") {
			throw new Error("imagegen: frame_duration_ms requires output_format gif");
		}
		const d = args.frame_duration_ms;
		if (!Number.isInteger(d) || d < 20) {
			throw new Error("imagegen: frame_duration_ms must be an integer >= 20");
		}
	}
	if (args.quality !== undefined && args.quality !== null) {
		const q = args.quality;
		if (typeof q !== "string" || !["low", "medium", "high", "xhigh", "max", "auto"].includes(q)) {
			throw new Error("imagegen: unsupported quality value");
		}
	}
	if (args.moderation !== undefined && args.moderation !== null) {
		if (args.moderation !== "auto" && args.moderation !== "low") {
			throw new Error("imagegen: moderation must be auto or low");
		}
	}
	if (
		args.safety_identifier !== undefined &&
		args.safety_identifier !== null &&
		(typeof args.safety_identifier !== "string" || args.safety_identifier.length > 128)
	) {
		throw new Error("imagegen: safety_identifier must be a string of at most 128 chars");
	}
	if (action === "edit" && args.input_fidelity !== undefined && args.input_fidelity !== null) {
		if (args.input_fidelity !== "high" && args.input_fidelity !== "low") {
			throw new Error("imagegen: input_fidelity must be high or low");
		}
	}
	validateSize(args.size, model, outputFormat);
	if (args.complexity !== undefined && args.complexity !== null) {
		if (!["low", "medium", "high"].includes(args.complexity)) {
			throw new Error("imagegen: complexity must be low, medium or high");
		}
	}

	const fields: Record<string, unknown> = { model, prompt };
	const echo: Record<string, unknown> = { action, model, prompt, n };
	const allowed = new Set<string>([
		...COMMON_PARAMS,
		...(action === "edit" ? [...EDIT_ONLY_PARAMS, "mask", "markup"] : []),
	]);

	if (svg) {
		fields.svg = svg;
		echo.svg = svg;
	}
	for (const key of allowed) {
		if (key === "model" || key === "prompt" || key === "svg") continue;
		const value = args[key];
		if (value === undefined || value === null) continue;
		if (key === "mask" || key === "markup") continue; // handled as files
		fields[key] = value;
		echo[key] = value;
	}
	if (fields.n === undefined) fields.n = n;

	if (action === "generate") {
		for (const key of EDIT_ONLY_PARAMS) {
			if (args[key] !== undefined) {
				throw new Error(`imagegen: ${key} is not supported for image generation`);
			}
		}
	}
	for (const key of Object.keys(args)) {
		if (LOCAL_ONLY.has(key)) continue;
		if (allowed.has(key)) continue;
		if (key === "stream" || key === "partial_images") continue;
		if (DEPRECATED.has(key)) {
			throw new Error(`imagegen: ${key} is deprecated and is never sent`);
		}
		throw new Error(`imagegen: unsupported parameter: ${key}`);
	}

	const metadata = args.metadata === true || args.save_metadata === true;
	return { fields, outputFormat, metadata, echo };
}

function normalizeFormat(value: unknown): ImageFormat {
	if (value === undefined || value === null) return "png";
	if (typeof value !== "string" || !FORMATS.includes(value as ImageFormat)) {
		throw new Error("imagegen: output_format must be png, jpeg, webp, gif or svg");
	}
	return value as ImageFormat;
}

function normalizeSvg(value: unknown): { model?: string; reasoning?: unknown } | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "object" || Array.isArray(value)) {
		throw new Error("imagegen: svg must be an object with a model");
	}
	const svg = value as Record<string, unknown>;
	if (svg.model !== undefined && (typeof svg.model !== "string" || !svg.model.trim())) {
		throw new Error("imagegen: svg.model must be a non-empty string");
	}
	return value as { model?: string; reasoning?: unknown };
}

async function loadEditInputs(
	args: Record<string, any>,
	cwd: string,
	params: { outputFormat: ImageFormat },
	cache: InputCache,
): Promise<EditInputs> {
	const raw = args.images;
	if (!Array.isArray(raw) || raw.length === 0) {
		throw new Error("imagegen: edits require images: string[] of local file paths");
	}
	if (raw.length > MAX_INPUT_IMAGES) {
		throw new Error(`imagegen: at most ${MAX_INPUT_IMAGES} input images are supported`);
	}
	const images: LoadedInput[] = [];
	for (const [index, value] of raw.entries()) {
		images.push(
			await loadInput(value, cwd, cache, {
				label: `images[${index}]`,
				allowed: INPUT_FORMATS,
				maxBytes: MAX_INPUT_IMAGE_BYTES,
			}),
		);
	}
	if (args.mask !== undefined && args.markup !== undefined) {
		throw new Error("imagegen: mask and markup cannot be combined");
	}
	let mask: LoadedInput | undefined;
	if (args.mask !== undefined) {
		if (params.outputFormat === "gif") {
			throw new Error("imagegen: GIF output does not support mask");
		}
		mask = await loadInput(args.mask, cwd, cache, {
			label: "mask",
			allowed: ["png"],
			maxBytes: MAX_MASK_BYTES,
		});
		if (!mask.alpha) throw new Error("imagegen: mask requires a PNG with alpha");
		if (
			(mask.width && images[0].width && mask.width !== images[0].width) ||
			(mask.height && images[0].height && mask.height !== images[0].height)
		) {
			throw new Error("imagegen: mask dimensions must match the first input image");
		}
	}
	let markup: LoadedInput | undefined;
	if (args.markup !== undefined) {
		markup = await loadInput(args.markup, cwd, cache, {
			label: "markup",
			allowed: ["png"],
			maxBytes: MAX_INPUT_IMAGE_BYTES,
		});
		if (!markup.alpha) throw new Error("imagegen: markup requires a PNG with transparent pixels");
		// Rotation does not change pixel count.
		for (const image of [images[0], markup]) {
			if (!image.width || !image.height) throw new Error("imagegen: cannot verify markup input dimensions");
			if (image.width * image.height > 16_777_216)
				throw new Error("imagegen: markup and first image must each be at most 16,777,216 pixels");
		}
		if (
			markup.width &&
			markup.height &&
			images[0].width &&
			images[0].height &&
			(markup.width !== images[0].width || markup.height !== images[0].height)
		) {
			throw new Error(
				"imagegen: markup dimensions must match the first input image",
			);
		}
	}
	return { images, mask, markup };
}

async function loadInput(
	value: unknown,
	cwd: string,
	cache: InputCache,
	opts: { label: string; allowed: ImageFormat[]; maxBytes: number },
): Promise<LoadedInput> {
	if (typeof value !== "string" || !value.trim()) {
		throw new Error(`imagegen: ${opts.label} must be a local file path`);
	}
	const raw = localPath(value);
	const path = resolve(cwd, raw);
	const input = cache.get(path) ?? await readInput(path, raw, opts);
	if (input.file.size > opts.maxBytes) throw new Error(`imagegen: ${opts.label} exceeds the size limit`);
	if (!opts.allowed.includes(input.format)) {
		throw new Error(`imagegen: ${opts.label} must be ${opts.allowed.join("/")} (got ${input.format})`);
	}
	cache.set(path, input);
	return input;
}

// Header capability only: tRNS may supply transparency without an alpha channel.
// Do not inflate pixels or read the approved file again.
function pngMayHaveAlpha(bytes: Buffer): boolean {
	if (bytes[25] === 4 || bytes[25] === 6) return true;
	for (let offset = 33; offset + 12 <= bytes.length;) {
		const length = bytes.readUInt32BE(offset);
		if (offset + 12 + length > bytes.length) break;
		const type = bytes.toString("ascii", offset + 4, offset + 8);
		if (type === "tRNS") return true;
		if (type === "IDAT" || type === "IEND") break;
		offset += length + 12;
	}
	return false;
}
async function readInput(path: string, raw: string, opts: { label: string; maxBytes: number }): Promise<LoadedInput> {
	let info;
	try {
		info = await stat(path);
	} catch {
		throw new Error(`imagegen: ${opts.label} not found: ${raw}`);
	}
	if (!info.isFile()) throw new Error(`imagegen: ${opts.label} is not a regular file`);
	if (info.size === 0) throw new Error(`imagegen: ${opts.label} is empty`);
	if (info.size > opts.maxBytes) {
		throw new Error(`imagegen: ${opts.label} exceeds the size limit`);
	}
	const bytes = await readFile(path);
	if (bytes.length > opts.maxBytes) {
		throw new Error(`imagegen: ${opts.label} exceeds the size limit`);
	}
	const detected = detectImage(bytes);
	if (!detected) {
		throw new Error(`imagegen: ${opts.label} is not a supported image`);
	}
	const name = `input.${EXTENSIONS[detected.format]}`;
	const alpha = detected.format === "png" && pngMayHaveAlpha(bytes);
	return { path, ...detected, alpha, file: new File([bytes], name, { type: MIME[detected.format] }) };
}

function buildEditForm(fields: Record<string, unknown>, inputs: EditInputs): FormData {
	const form = new FormData();
	for (const image of inputs.images) {
		// Official Images API examples upload repeated inputs as `image[]`.
		form.append("image[]", image.file);
	}
	if (inputs.mask) form.append("mask", inputs.mask.file);
	if (inputs.markup) form.append("markup", inputs.markup.file);
	for (const [key, value] of Object.entries(fields)) {
		if (key === "svg") {
			const author = value as { model: string; reasoning?: { effort?: string } };
			form.append("svg[model]", author.model);
			if (author.reasoning?.effort) form.append("svg[reasoning][effort]", author.reasoning.effort);
			continue;
		}
		form.append(key, String(value));
	}
	return form;
}

function tokenUsage(value: unknown, details = true): Record<string, unknown> | undefined {
	if (!value || typeof value !== "object") return;
	const usage: Record<string, unknown> = {};
	for (const [key, count] of Object.entries(value)) {
		if (/^(input|output|total|reasoning|text|image|cached)_tokens$/.test(key) && Number.isSafeInteger(count)) usage[key] = count;
		if (key === "model" && typeof count === "string" && /^[\w.-]{1,128}$/.test(count)) usage.model = count;
		if (details && (key === "input_tokens_details" || key === "output_tokens_details")) usage[key] = tokenUsage(count, false);
	}
	return usage;
}

async function persistResponse(
	raw: Buffer,
	opts: {
		cwd: string;
		outputDir: string;
		count: number;
		expectedFormat: ImageFormat;
		warnings: string[];
		metadata: boolean;
		request: Record<string, unknown>;
	},
): Promise<ImagesResult> {
	let payload: any;
	try {
		payload = JSON.parse(raw.toString("utf8"));
	} catch {
		throw new Error("imagegen: response is not valid JSON");
	}
	if (!payload || typeof payload !== "object") {
		throw new Error("imagegen: unexpected response body");
	}
	if (!Array.isArray(payload.data)) payload.data = [];
	const responseFormat =
		typeof payload.output_format === "string" &&
		FORMATS.includes(payload.output_format as ImageFormat)
			? (payload.output_format as ImageFormat)
			: undefined;
	const expected = responseFormat ?? opts.expectedFormat;
	const ready = await mkdir(opts.outputDir, { recursive: true }).then(() => true, () => false);
	const created =
		typeof payload.created === "number" && Number.isFinite(payload.created)
			? payload.created
			: Math.floor(Date.now() / 1000);
	const stamp = new Date(created * 1000)
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d+Z$/, "Z");

	const files: SavedImage[] = [];
	async function save(index: number, item: any) {
		if (!item || typeof item !== "object") {
			throw new Error(`imagegen: image ${index + 1} is malformed`);
		}
		if (typeof item.b64_json !== "string" || !item.b64_json) {
			if (item.url) {
				throw new Error(
					"imagegen: URL responses are not supported; expected base64 image data",
				);
			}
			throw new Error(`imagegen: image ${index + 1} has no b64_json`);
		}
		let bytes: Buffer;
		try {
			bytes = decodeBase64Strict(item.b64_json);
		} catch {
			throw new Error(`imagegen: image ${index + 1} has invalid base64 data`);
		}
		const detected = detectImage(bytes);
		if (!detected) {
			throw new Error(`imagegen: image ${index + 1} is not a recognizable image`);
		}
		if (detected.format !== expected) {
			opts.warnings.push(
				`image ${index + 1}: declared ${expected} but bytes are ${detected.format}; saved as ${detected.format}`,
			);
		}
		const ext = EXTENSIONS[detected.format];
		if (!ready) throw new Error("imagegen: output directory unavailable");
		const path = await writeUnique(
			opts.outputDir,
			`image-${stamp}-${index + 1}`,
			ext,
			bytes,
		);
		const saved: SavedImage = {
			index,
			path,
			format: detected.format,
			bytes: bytes.length,
		};
		if (detected.width) saved.width = detected.width;
		if (detected.height) saved.height = detected.height;
		files.push(saved);
		if (opts.metadata) {
			await writeFile(
				`${path}.json`,
				JSON.stringify(
					{
						created,
						request: opts.request,
						output_format: detected.format,
						declared_output_format: responseFormat,
						size: payload.size,
						quality: payload.quality,
						background: payload.background,
						usage: payload.usage,
						svg_usage: payload.svg_usage,
						file: { path, bytes: saved.bytes, width: saved.width, height: saved.height },
					},
					null,
					2,
				),
				"utf8",
			).catch(() => opts.warnings.push(`image ${index + 1}: metadata could not be saved`));
		}
	}
	const errors: NonNullable<ImagesResult["errors"]> = [];
	for (let index = 0; index < Math.max(opts.count, payload.data.length); index++) {
		if (!payload.data.length) {
			errors.push({ index, error: "imagegen: no images returned" });
			continue;
		}
		try {
			await save(index, payload.data[index]);
		} catch (error) {
			const message = error instanceof Error && error.message.startsWith("imagegen: ")
				? error.message : "Could not save image";
			errors.push({ index, error: message });
		}
	}
	return {
		files, usage: tokenUsage(payload.usage), svg_usage: tokenUsage(payload.svg_usage),
		...(errors.length ? { errors, error: "Some images failed. Request may have been billed. Retrying may incur additional charges." } : {}),
	};
}

function decodeBase64Strict(value: string): Buffer {
	const trimmed = value.trim();
	if (!trimmed || trimmed.length % 4 !== 0) throw new Error("invalid base64 length");
	if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) throw new Error("invalid base64 alphabet");
	const bytes = Buffer.from(trimmed, "base64");
	if (bytes.length === 0) throw new Error("empty base64 payload");
	return bytes;
}

async function writeUnique(
	dir: string,
	base: string,
	ext: string,
	bytes: Buffer,
): Promise<string> {
	for (let attempt = 0; attempt < 20; attempt += 1) {
		const suffix = randomBytes(4).toString("hex");
		const path = resolve(dir, `${base}-${suffix}.${ext}`);
		let handle;
		try {
			handle = await open(path, "wx");
			await handle.writeFile(bytes);
			return path;
		} catch (err: any) {
			if (!handle && err?.code === "EEXIST") continue;
			if (handle) {
				await handle.close().catch(() => {});
				handle = undefined;
				await unlink(path).catch(() => {});
			}
			throw err;
		} finally {
			await handle?.close().catch(() => {});
		}
	}
	throw new Error("imagegen: could not allocate a unique output file name");
}

async function readBodyBounded(response: Response, limit: number): Promise<Buffer> {
	const declared = response.headers?.get?.("content-length");
	if (declared && /^\d+$/.test(declared) && Number(declared) > limit) {
		throw new Error("imagegen: response exceeds the size limit");
	}
	const body = response.body;
	if (!body || typeof body.getReader !== "function") {
		const buffer = Buffer.from(await response.arrayBuffer());
		if (buffer.length > limit) throw new Error("imagegen: response exceeds the size limit");
		return buffer;
	}
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > limit) {
				await reader.cancel().catch(() => {});
				throw new Error("imagegen: response exceeds the size limit");
			}
			chunks.push(value);
		}
	} finally {
		try {
			reader.releaseLock();
		} catch {
			/* already released */
		}
	}
	return Buffer.concat(chunks);
}

async function readErrorDetail(response: Response, secrets: string[]): Promise<string> {
	let text = "";
	try {
		text = (await readBodyBounded(response, MAX_ERROR_BYTES)).toString("utf8");
	} catch {
		return "";
	}
	try {
		const parsed = JSON.parse(text);
		const error = parsed?.error ?? parsed;
		const parts: string[] = [];
		for (const key of ["type", "code", "param", "message"]) {
			const value = error?.[key];
			if (typeof value === "string" && value) parts.push(`${key}=${value}`);
		}
		if (parts.length) return clamp(redact(parts.join(" "), secrets), 600);
	} catch {
		/* fall through */
	}
	return clamp(redact(text, secrets), 400);
}

function httpError(status: number, detail: string, requestId?: string): Error {
	const base = `imagegen: OpenAI Images API returned HTTP ${status}`;
	const suffix = detail ? `: ${detail}` : "";
	const rid = requestId ? ` (request id ${requestId})` : "";
	return new Error(base + suffix + rid);
}

function sanitizeError(err: unknown, secrets: string[]): Error {
	const message = err instanceof Error ? err.message : String(err);
	const code = (err as any)?.code;
	const cause = typeof code === "string" ? ` (${code})` : "";
	const reason = redact(message.replace(/\s+/g, " ").trim(), secrets);
	return new Error(
		clamp(`imagegen: request failed${cause}: ${reason}`, 600),
	);
}

function cancelledError(timedOut: boolean, timeoutMs: number): Error {
	return new Error(
		timedOut
			? `imagegen: request timed out after ${Math.round(timeoutMs)}ms`
			: "imagegen: request cancelled",
	);
}

function redact(text: string, secrets: string[]): string {
	let out = text;
	for (const secret of secrets) {
		if (typeof secret === "string" && secret.length >= 8) {
			out = out.split(secret).join("[redacted]");
		}
	}
	return out.replace(/sk-[A-Za-z0-9_-]{8,}/g, "[redacted]");
}

function clamp(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Sniffs the container format and, when cheap, the pixel dimensions. */
export function detectImage(bytes: Buffer): Detected | undefined {
	if (bytes.length >= 33 && bytes.subarray(0, 8).equals(PNG_SIG)) {
		if (bytes.subarray(12, 16).toString("latin1") !== "IHDR") return undefined;
		const width = bytes.readUInt32BE(16);
		const height = bytes.readUInt32BE(20);
		if (!width || !height) return undefined;
		return { format: "png", width, height };
	}
	if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		const jpeg = jpegSize(bytes);
		return { format: "jpeg", ...jpeg };
	}
	if (
		bytes.length >= 30 &&
		bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
		bytes.subarray(8, 12).toString("latin1") === "WEBP"
	) {
		const webp = webpSize(bytes);
		if (!webp) return undefined;
		return { format: "webp", ...webp };
	}
	if (bytes.length >= 13) {
		const magic = bytes.subarray(0, 6).toString("latin1");
		if (magic === "GIF87a" || magic === "GIF89a") {
			const width = bytes.readUInt16LE(6);
			const height = bytes.readUInt16LE(8);
			if (!width || !height) return undefined;
			return { format: "gif", width, height };
		}
	}
	const svg = svgInfo(bytes);
	if (svg) return svg;
	return undefined;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function jpegSize(bytes: Buffer): { width?: number; height?: number } {
	let offset = 2;
	while (offset + 4 <= bytes.length) {
		if (bytes[offset] !== 0xff) {
			offset += 1;
			continue;
		}
		const marker = bytes[offset + 1];
		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			offset += 2;
			continue;
		}
		const length = bytes.readUInt16BE(offset + 2);
		if (length < 2) return {};
		if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
			if (offset + 9 > bytes.length) return {};
			return {
				height: bytes.readUInt16BE(offset + 5),
				width: bytes.readUInt16BE(offset + 7),
			};
		}
		offset += 2 + length;
	}
	return {};
}

function webpSize(bytes: Buffer): { width?: number; height?: number } | undefined {
	const chunk = bytes.subarray(12, 16).toString("latin1");
	const data = 20;
	if (chunk === "VP8X") {
		if (bytes.length < 30) return {};
		return {
			width: 1 + bytes.readUIntLE(24, 3),
			height: 1 + bytes.readUIntLE(27, 3),
		};
	}
	if (chunk === "VP8 ") {
		if (bytes.length < 30) return {};
		if (!(bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a)) return {};
		return {
			width: bytes.readUInt16LE(26) & 0x3fff,
			height: bytes.readUInt16LE(28) & 0x3fff,
		};
	}
	if (chunk === "VP8L") {
		if (bytes.length < data + 6) return {};
		if (bytes[data] !== 0x2f) return {};
		const b0 = bytes[data + 1];
		const b1 = bytes[data + 2];
		const b2 = bytes[data + 3];
		const b3 = bytes[data + 4];
		return {
			width: 1 + (((b1 & 0x3f) << 8) | b0),
			height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
		};
	}
	return {};
}

function svgInfo(bytes: Buffer): Detected | undefined {
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return undefined;
	}
	const head = text.replace(/^\uFEFF/, "").trimStart();
	if (!/^(<\?xml[\s\S]*?\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(head)) {
		return undefined;
	}
	if (!/<\/svg\s*>/i.test(head)) return undefined;
	if (/<script[\s>]/i.test(head)) return undefined;
	const open = head.match(/<svg\b[^>]*>/i)?.[0] ?? "";
	const detected: Detected = { format: "svg" };
	const width = open.match(/\bwidth\s*=\s*["']([\d.]+)/i)?.[1];
	const height = open.match(/\bheight\s*=\s*["']([\d.]+)/i)?.[1];
	if (width && height) {
		detected.width = Math.round(Number(width));
		detected.height = Math.round(Number(height));
	} else {
		const viewBox = open.match(/\bviewBox\s*=\s*["']\s*[-\d.]+[,\s]+[-\d.]+[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
		if (viewBox) {
			detected.width = Math.round(Number(viewBox[1]));
			detected.height = Math.round(Number(viewBox[2]));
		}
	}
	return detected;
}