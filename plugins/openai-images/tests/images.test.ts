import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { tmpdir } from "node:os";
import { localPath, runImages, detectImage, DEFAULT_MODEL } from "../src/images.ts";

const KEY = "sk-test-do-not-leak-1234567890";
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function png(width: number, height: number, fill = 0): Buffer {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	const chunk = Buffer.alloc(8 + 13);
	chunk.writeUInt32BE(13, 0);
	chunk.write("IHDR", 4, "latin1");
	ihdr.copy(chunk, 8);
	return Buffer.concat([PNG_SIG, chunk, Buffer.from([fill, fill, fill, fill])]);
}

function jpeg(width: number, height: number): Buffer {
	const b = Buffer.from([
		0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x00, 0x00, 0x00, 0x03, 0x01, 0x22,
		0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
	]);
	b.writeUInt16BE(height, 7);
	b.writeUInt16BE(width, 9);
	return b;
}

function webp(width: number, height: number): Buffer {
	const b = Buffer.alloc(30);
	b.write("RIFF", 0, "latin1");
	b.writeUInt32LE(22, 4);
	b.write("WEBP", 8, "latin1");
	b.write("VP8X", 12, "latin1");
	b.writeUInt32LE(10, 16);
	b[20] = 0x10;
	b.writeUIntLE(width - 1, 24, 3);
	b.writeUIntLE(height - 1, 27, 3);
	return b;
}

function gif(width: number, height: number): Buffer {
	const b = Buffer.alloc(16);
	b.write("GIF89a", 0, "latin1");
	b.writeUInt16LE(width, 6);
	b.writeUInt16LE(height, 8);
	return b;
}

function svg(width = 40, height = 20): Buffer {
	return Buffer.from(
		`<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="4" height="4"/></svg>`,
		"utf8",
	);
}

interface Call {
	url: string;
	init: any;
}

function responder(
	handler: (call: Call) => Response | Promise<Response>,
): { fetcher: typeof fetch; calls: Call[] } {
	const calls: Call[] = [];
	const fetcher = (async (url: any, init: any) => {
		const call = { url: String(url), init };
		calls.push(call);
		return handler(call);
	}) as unknown as typeof fetch;
	return { fetcher, calls };
}

function json(payload: unknown, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(payload), {
		status: 200,
		headers: { "content-type": "application/json", "x-request-id": "req_test_1", ...headers },
	});
}

function b64(bytes: Buffer): string {
	return bytes.toString("base64");
}

async function workspace(t: any): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "images-test-"));
	t.after(async () => {
		await rm(dir, { recursive: true, force: true });
	});
	return dir;
}

function config(extra: Record<string, unknown> = {}) {
	return { apiKey: KEY, ...extra };
}

test("local paths distinguish native drives from schemes and UNC", () => {
	for (const path of ["file-demo.png", "./file-abc", "nested/a b.png"]) assert.equal(localPath(path), path);
	for (const path of ["C:\\art\\a.png", "D:/a.png"]) {
		assert.equal(localPath(path, true), path);
		assert.throws(() => localPath(path, false));
	}
	for (const path of ["https://host/x", "file:///x", "\\\\host\\x", "//host/x", "\\/host/x", "C:foo", "a://host", " x", "x\n"]) {
		for (const windows of [true, false]) assert.throws(() => localPath(path, windows));
	}
});

test("reject retired IDs and unsupported GPT Image 2 controls, not future models", async t => {
	const cwd = await workspace(t);
	const { fetcher, calls } = responder(() => json({data:[{b64_json:b64(png(1,1))}]}));
	const args = {action:"generate", prompt:"p"};
	for (const model of ["gpt-image-2","gpt-image-2-2026-04-21"]) {
		for (const quality of ["xhigh","max"]) await assert.rejects(runImages({...args,model,quality},config(),{cwd},fetcher), /quality/);
		await assert.rejects(runImages({...args,action:"edit",model,input_fidelity:"high"},config(),{cwd},fetcher), /omit input_fidelity/);
	}
	for (const model of ["gpt-image-1","gpt-image-1-mini","gpt-image-1.5","gpt-image-1.5-2025-12-16","chatgpt-image-latest","dall-e-2","dall-e-3"]) {
		await assert.rejects(runImages({...args,model},config(),{cwd},fetcher), /shut down/);
	}
	assert.equal(calls.length,0);
	await runImages({...args,model:"future-model",quality:"max"},config(),{cwd},fetcher);
	assert.equal(calls.length,1);
});
test("generate: sends JSON passthrough params and saves unique originals", async (t) => {
	const cwd = await workspace(t);
	const first = png(64, 48, 1);
	const second = png(32, 32, 2);
	const usage = {
		input_tokens: 12,
		output_tokens: 50,
		total_tokens: 62,
		input_tokens_details: { text_tokens: 4, image_tokens: 8 },
	};
	const { fetcher, calls } = responder(() =>
		json({
			created: 1_700_000_000,
			data: [{ b64_json: b64(first) }, { b64_json: b64(second) }],
			output_format: "png",
			size: "1024x1024",
			quality: "high",
			background: "opaque",
			usage,
		}),
	);

	const result = await runImages(
		{
			action: "generate",
			prompt: "a red fox",
			n: 2,
			size: "1024x1024",
			quality: "high",
			background: "opaque",
			output_format: "png",
			moderation: "low",
			complexity: "medium",
			safety_identifier: "user-42",
			preview: false,
		},
		config(),
		{ cwd },
		fetcher,
	);

	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, "https://api.openai.com/v1/images/generations");
	assert.equal(calls[0].init.method, "POST");
	assert.equal(calls[0].init.redirect, "error");
	assert.equal(calls[0].init.headers.authorization, `Bearer ${KEY}`);
	assert.equal(calls[0].init.headers["content-type"], "application/json");
	assert.equal(typeof calls[0].init.body, "string");

	const body = JSON.parse(calls[0].init.body);
	assert.equal(body.stream, undefined);
	assert.equal(body.partial_images, undefined);
	assert.equal(body.response_format, undefined);
	assert.deepEqual(body, {
		model: DEFAULT_MODEL,
		prompt: "a red fox",
		n: 2,
		size: "1024x1024",
		quality: "high",
		background: "opaque",
		output_format: "png",
		moderation: "low",
		complexity: "medium",
		safety_identifier: "user-42",
	});
	assert.equal(result.files.length, 2);
	assert.deepEqual(result.files[0].format, "png");
	assert.equal(result.files[0].bytes, first.length);
	assert.equal(result.files[0].width, 64);
	assert.equal(result.files[0].height, 48);
	assert.equal(result.files[1].width, 32);
	assert.match(result.files[0].path, /\.png$/);
	assert.ok(result.files[0].path.startsWith(cwd));
	assert.ok(result.files[0].path.includes("/output/imagegen/"));
	assert.deepEqual(await readFile(result.files[0].path), first);
	assert.deepEqual(result.usage, usage);
	assert.equal(result.requestId, "req_test_1");
	assert.equal(result.warnings, undefined);

	// Second identical call must not overwrite the first files.
	const again = await runImages(
		{ action: "generate", prompt: "a red fox", n: 2 },
		config(),
		{ cwd },
		fetcher,
	);
	assert.notEqual(again.files[0].path, result.files[0].path);
	assert.deepEqual(await readFile(result.files[0].path), first);
});

test("generate: resolves output dir from args, config or the default", async (t) => {
	const cwd = await workspace(t);
	const { fetcher, calls } = responder(() =>
		json({ created: 1, data: [{ b64_json: b64(png(8, 8)) }] }),
	);

	const fromConfig = await runImages(
		{ action: "generate", prompt: "p" },
		config({ model: "gpt-image-2.5-flare", outputDir: "custom/dir" }),
		{ cwd },
		fetcher,
	);
	assert.equal(JSON.parse(calls[0].init.body).model, "gpt-image-2.5-flare");
	assert.ok(fromConfig.files[0].path.includes("/custom/dir/"));

	const fromArgs = await runImages(
		{ action: "generate", prompt: "p", output_dir: "images/here" },
		config({ outputDir: "custom/dir" }),
		{ cwd },
		fetcher,
	);
	assert.ok(fromArgs.files[0].path.includes("/images/here/"));
	const body = JSON.parse(calls[1].init.body);
	assert.equal(body.output_dir, undefined);
	assert.equal(body.stream, undefined);
	assert.equal(body.partial_images, undefined);

	const fallback = await runImages(
		{ action: "generate", prompt: "p" },
		config(),
		{ cwd },
		fetcher,
	);
	assert.ok(fallback.files[0].path.includes("/output/imagegen/"));

	await assert.rejects(
		runImages({ action: "generate", prompt: "p", output_dir: 42 }, config(), { cwd }, fetcher),
		/output_dir must be a non-empty string/,
	);
});

test("edit: sends multipart with local files only", async (t) => {
	const cwd = await workspace(t);
	const source = join(cwd, "file-demo.png");
	const mask = join(cwd, "mask.png");
	await writeFile(source, png(64, 64));
	await writeFile(mask, png(64, 64));
	const out = jpeg(64, 64);
	const { fetcher, calls } = responder(() =>
		json({
			created: 1_700_000_100,
			data: [{ b64_json: b64(out) }],
			output_format: "jpeg",
		}),
	);

	const result = await runImages(
		{
			action: "edit",
			prompt: "add a hat",
			images: ["file-demo.png"],
			mask: "mask.png",
			output_format: "jpeg",
			output_compression: 80,
			input_fidelity: "high",
			quality: "high",
		},
		config(),
		{ cwd },
		fetcher,
	);

	assert.equal(calls[0].url, "https://api.openai.com/v1/images/edits");
	assert.equal(calls[0].init.redirect, "error");
	assert.equal(calls[0].init.headers["content-type"], undefined);
	const form = calls[0].init.body;
	assert.ok(form instanceof FormData);
	const images = form.getAll("image[]");
	assert.equal(images.length, 1);
	assert.equal((images[0] as File).name, "input.png");
	assert.equal((images[0] as File).type, "image/png");
	assert.equal(form.get("image"), null);
	const maskEntry = form.get("mask") as File;
	assert.ok(maskEntry instanceof File);
	assert.equal(maskEntry.name, "input.png");
	assert.equal(form.get("model"), DEFAULT_MODEL);
	assert.equal(form.get("prompt"), "add a hat");
	assert.equal(form.get("input_fidelity"), "high");
	assert.equal(form.get("output_compression"), "80");
	assert.equal(form.get("quality"), "high");
	assert.equal(form.get("n"), "1");
	assert.equal(form.get("stream"), null);
	assert.equal(form.get("partial_images"), null);
	assert.equal(form.get("images"), null);

	assert.equal(result.files.length, 1);
	assert.equal(result.files[0].format, "jpeg");
	assert.match(result.files[0].path, /\.jpg$/);
	assert.equal(result.files[0].width, 64);
	assert.deepEqual(await readFile(result.files[0].path), out);
});

test("overlays require alpha capability and markup respects both pixel limits", async t => {
	const cwd = await workspace(t);
	const { fetcher, calls } = responder(() => json({data:[{b64_json:b64(png(1,1))}]}));
	const edit = (fields: object) => runImages({action:"edit",prompt:"p",images:["base.png"],...fields},config(),{cwd},fetcher);
	const rgb = png(4096,4096);
	rgb[25] = 2;
	await writeFile(join(cwd,"base.png"),rgb);
	await assert.rejects(edit({mask:"base.png"}), /mask requires/);
	await assert.rejects(edit({markup:"base.png"}), /transparent pixels/);
	await writeFile(join(cwd,"large.png"),png(4096,4097));
	await assert.rejects(edit({markup:"large.png"}), /16,777,216/);
	const trns = Buffer.alloc(18);
	trns.writeUInt32BE(6);
	trns.write("tRNS",4);
	await writeFile(join(cwd,"alpha.png"),Buffer.concat([rgb,trns]));
	await assert.rejects(edit({images:["large.png"],markup:"alpha.png"}), /16,777,216/);
	assert.equal(calls.length,0);
	await edit({markup:"alpha.png"});
	await edit({mask:"alpha.png"});
	assert.equal(calls.length,2);
});
test("edit: markup passes as PNG and must match the first image", async (t) => {
	const cwd = await workspace(t);
	await writeFile(join(cwd, "a.png"), png(10, 10));
	await writeFile(join(cwd, "overlay.png"), png(10, 10));
	const { fetcher, calls } = responder(() =>
		json({ created: 1, data: [{ b64_json: b64(png(10, 10)) }] }),
	);
	await runImages(
		{ action: "edit", prompt: "p", images: ["a.png"], markup: "overlay.png" },
		config(),
		{ cwd },
		fetcher,
	);
	assert.equal((calls[0].init.body.get("markup") as File).name, "input.png");
	assert.equal(calls[0].init.body.get("mask"), null);

	await writeFile(join(cwd, "bad.png"), png(9, 10));
	await assert.rejects(
		runImages(
			{ action: "edit", prompt: "p", images: ["a.png"], markup: "bad.png" },
			config(),
			{ cwd },
			fetcher,
		),
		/markup dimensions/,
	);
});

test("streaming, partial images and unsupported combinations are rejected before fetch", async (t) => {
	const cwd = await workspace(t);
	await writeFile(join(cwd, "a.png"), png(4, 4));
	await writeFile(join(cwd, "a.jpg"), jpeg(4, 4));
	const { fetcher, calls } = responder(() =>
		json({ created: 1, data: [{ b64_json: b64(png(4, 4)) }] }),
	);
	const cfg = config();
	const ctx = { cwd };

	await assert.rejects(
		runImages({ action: "generate", prompt: "p", stream: true }, cfg, ctx, fetcher),
		/streaming responses are not supported/,
	);
	await assert.rejects(
		runImages({ action: "generate", prompt: "p", partial_images: 2 }, cfg, ctx, fetcher),
		/partial images/,
	);
	await writeFile(join(cwd, "vector.png"), svg());
	const edit = { action: "edit", prompt: "p", images: ["a.png"], output_format: "svg" };
	await assert.rejects(runImages({ ...edit, images: ["vector.png"] }, cfg, ctx, fetcher), /got svg/);
	await assert.rejects(runImages({ ...edit, n: 2 }, cfg, ctx, fetcher), /requires n=1/);
	await assert.rejects(runImages({ ...edit, output_compression: 50 }, cfg, ctx, fetcher), /output_compression/);
	await assert.rejects(
		runImages(
			{ action: "generate", prompt: "p", output_format: "svg", n: 2 },
			cfg,
			ctx,
			fetcher,
		),
		/SVG output requires n=1/,
	);
	await assert.rejects(
		runImages({ action: "generate", prompt: "p", mask: "a.png" }, cfg, ctx, fetcher),
		/mask is only supported for edits/,
	);
	await assert.rejects(
		runImages({ action: "generate", prompt: "p", images: ["a.png"] }, cfg, ctx, fetcher),
		/images are only supported for edits/,
	);
	await assert.rejects(
		runImages({ action: "edit", prompt: "p", images: ["https://x.test/a.png"] }, cfg, ctx, fetcher),
		/not a URL/,
	);
	await assert.rejects(
		runImages({ action: "edit", prompt: "p", images: ["file-abc123"] }, cfg, ctx, fetcher),
		/not found/,
	);
	await assert.rejects(
		runImages(
			{ action: "edit", prompt: "p", images: Array.from({ length: 17 }, () => "a.png") },
			cfg,
			ctx,
			fetcher,
		),
		/at most 16 input images/,
	);
	await assert.rejects(
		runImages({ action: "edit", prompt: "p", images: ["a.png"], mask: "a.jpg" }, cfg, ctx, fetcher),
		/mask must be png/,
	);
	await assert.rejects(
		runImages(
			{ action: "edit", prompt: "p", images: ["a.png"], mask: "a.png", markup: "a.png" },
			cfg,
			ctx,
			fetcher,
		),
		/cannot be combined/,
	);
	await writeFile(join(cwd, "small-mask.png"), png(4, 2));
	await assert.rejects(
		runImages(
			{ action: "edit", prompt: "p", images: ["a.png"], mask: "small-mask.png" },
			cfg,
			ctx,
			fetcher,
		),
		/mask dimensions must match/,
	);
	await assert.rejects(
		runImages({ action: "generate", prompt: "p", frame_count: 9 }, cfg, ctx, fetcher),
		/frame_count requires output_format gif/,
	);
	await assert.rejects(
		runImages(
			{ action: "generate", prompt: "p", output_format: "png", output_compression: 50 },
			cfg,
			ctx,
			fetcher,
		),
		/output_compression requires/,
	);
	await assert.rejects(
		runImages(
			{ action: "generate", prompt: "p", output_format: "jpeg", background: "transparent" },
			cfg,
			ctx,
			fetcher,
		),
		/transparent background/,
	);
	await assert.rejects(
		runImages({ action: "generate", prompt: "p", n: 11 }, cfg, ctx, fetcher),
		/n must be an integer/,
	);
	await assert.rejects(
		runImages(
			{ action: "edit", prompt: "p", images: ["a.png"], output_format: "png", output_compression: 10 },
			cfg,
			ctx,
			fetcher,
		),
		/output_compression requires/,
	);
	await assert.rejects(
		runImages({ action: "generate", prompt: "p", unsupported_thing: 1 }, cfg, ctx, fetcher),
		/unsupported parameter: unsupported_thing/,
	);
	await assert.rejects(
		runImages({ action: "generate", prompt: "p", response_format: "url" }, cfg, ctx, fetcher),
		/response_format is deprecated/,
	);
	await assert.rejects(
		runImages(
			{ action: "generate", prompt: "p", input_fidelity: "high" },
			cfg,
			ctx,
			fetcher,
		),
		/input_fidelity is not supported for image generation/,
	);
	await assert.rejects(
		runImages(
			{ action: "generate", prompt: "p", output_format: "png", svg: { model: "m" } },
			cfg,
			ctx,
			fetcher,
		),
		/svg requires output_format=svg/,
	);
	assert.equal(calls.length, 0);
});

test("HTTP errors are sanitized and never retried", async (t) => {
	const cwd = await workspace(t);
	const { fetcher, calls } = responder(
		() =>
			new Response(
				JSON.stringify({
					error: {
						type: "invalid_request_error",
						code: "invalid_size",
						param: "size",
						message: `bad size for key ${KEY}`,
					},
				}),
				{
					status: 400,
					headers: { "content-type": "application/json", "x-request-id": "req_err_1" },
				},
			),
	);
	await assert.rejects(
		runImages({ action: "generate", prompt: "p" }, config(), { cwd }, fetcher),
		(err: Error) => {
			assert.match(err.message, /HTTP 400/);
			assert.match(err.message, /invalid_size/);
			assert.match(err.message, /req_err_1/);
			assert.ok(!err.message.includes(KEY));
			return true;
		},
	);
	assert.equal(calls.length, 1);

	const rateLimited = responder(
		() =>
			new Response(JSON.stringify({ error: { message: "slow down" } }), {
				status: 429,
				headers: { "content-type": "application/json", "retry-after": "1" },
			}),
	);
	await assert.rejects(
		runImages({ action: "generate", prompt: "p" }, config(), { cwd }, rateLimited.fetcher),
		/HTTP 429/,
	);
	assert.equal(rateLimited.calls.length, 1);
});

test("network failures are sanitized without echoing the prompt or key", async (t) => {
	const cwd = await workspace(t);
	const prompt = "a very secret prompt about otters";
	const { fetcher } = responder(() => {
		throw new Error(`connect ECONNREFUSED while sending ${prompt} with ${KEY}`);
	});
	await assert.rejects(
		runImages({ action: "generate", prompt }, config(), { cwd }, fetcher),
		(err: Error) => {
			assert.match(err.message, /request failed/);
			assert.match(err.message, /ECONNREFUSED/);
			assert.ok(!err.message.includes(KEY));
			assert.ok(!err.message.includes(prompt));
			return true;
		},
	);
});

test("response contract violations fail without writing files", async (t) => {
	const cwd = await workspace(t);
	const cases: Array<[string, () => Response, RegExp]> = [
		["empty data", () => json({ created: 1, data: [] }), /no images returned/],
		["url only", () => json({ created: 1, data: [{ url: "https://x.test/a.png" }] }), /URL responses/],
		["bad base64", () => json({ created: 1, data: [{ b64_json: "@@@" }] }), /invalid base64/],
		[
			"event stream",
			() =>
				new Response("data: {}\n\n", {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				}),
			/streaming response/,
		],
		[
			"unrecognizable bytes",
			() => json({ created: 1, data: [{ b64_json: b64(Buffer.from("not an image")) }] }),
			/not a recognizable image/,
		],
		[
			"svg with script",
			() =>
				json({
					created: 1,
					data: [{ b64_json: b64(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>')) }],
					output_format: "svg",
				}),
			/not a recognizable image/,
		],
	];
	for (const [name, make, expected] of cases) {
		const { fetcher } = responder(make);
		await assert.rejects(
			runImages({ action: "generate", prompt: "p" }, config(), { cwd }, fetcher),
			expected,
			name,
		);
	}
});

test("format is sniffed from bytes and mismatches warn", async (t) => {
	const cwd = await workspace(t);
	const { fetcher } = responder(() =>
		json({
			created: 1,
			data: [{ b64_json: b64(webp(20, 10)) }],
			output_format: "png",
		}),
	);
	const result = await runImages(
		{ action: "generate", prompt: "p", output_format: "png" },
		config(),
		{ cwd },
		fetcher,
	);
	assert.equal(result.files[0].format, "webp");
	assert.match(result.files[0].path, /\.webp$/);
	assert.equal(result.files[0].width, 20);
	assert.equal(result.files[0].height, 10);
	assert.ok(result.warnings?.some((w) => /declared png but bytes are webp/.test(w)));
});

test("SVG edit uploads raster input and multipart author fields", async (t) => {
	const cwd = await workspace(t);
	await writeFile(join(cwd, "photo.png"), png(4, 4));
	const { fetcher, calls } = responder(() => json({ data: [{ b64_json: b64(svg()) }], output_format: "svg" }));
	const args = { action: "edit", prompt: "logo", images: ["photo.png"], output_format: "svg" };
	for (const author of [undefined, { model: "author", reasoning: { effort: "low" } }]) {
		const result = await runImages({ ...args, svg: author }, config(), { cwd }, fetcher);
		const form = calls.at(-1)!.init.body as FormData;
		assert.equal(form.get("svg"), null);
		assert.equal(form.get("svg[model]"), author?.model ?? null);
		assert.equal(form.get("svg[reasoning][effort]"), author?.reasoning.effort ?? null);
		assert.equal(result.files[0].format, "svg");
	}
});
test("SVG generate is saved as text without preview hints", async (t) => {
	const cwd = await workspace(t);
	const doc = svg(120, 60);
	const { fetcher, calls } = responder(() =>
		json({
			created: 1,
			data: [{ b64_json: b64(doc) }],
			output_format: "svg",
			svg_usage: { model: "svg-author", input_tokens: 1, output_tokens: 2, total_tokens: 3, reasoning_tokens: 0 },
		}),
	);
	const result = await runImages(
		{ action: "generate", prompt: "a logo", output_format: "svg", svg: { model: "svg-author" } },
		config(),
		{ cwd },
		fetcher,
	);
	assert.deepEqual(JSON.parse(calls[0].init.body).svg, { model: "svg-author" });
	assert.equal(result.files[0].format, "svg");
	assert.equal(result.files[0].width, 120);
	assert.equal(result.files[0].height, 60);
	assert.deepEqual(await readFile(result.files[0].path), doc);
	assert.equal(result.usage, undefined);
	assert.equal((result.svg_usage as { model: string }).model, "svg-author");
});

test("timeout and external cancellation abort the request", async (t) => {
	const cwd = await workspace(t);
	const hanging = (async (_url: any, init: any) =>
		new Promise<Response>((_resolve, reject) => {
			const signal: AbortSignal = init.signal;
			const fail = () => reject(signal.reason ?? new Error("aborted"));
			if (signal.aborted) return fail();
			signal.addEventListener("abort", fail, { once: true });
		})) as unknown as typeof fetch;

	await assert.rejects(
		runImages({ action: "generate", prompt: "p" }, config({ timeoutMs: 25 }), { cwd }, hanging),
		/timed out/,
	);

	const controller = new AbortController();
	controller.abort();
	await assert.rejects(
		runImages(
			{ action: "generate", prompt: "p" },
			config(),
			{ cwd, signal: controller.signal },
			hanging,
		),
		/cancelled/,
	);
});

test("metadata sidecar is optional and never contains the API key", async (t) => {
	const cwd = await workspace(t);
	const bytes = png(4, 4);
	const usage = { input_tokens: 1, output_tokens: 2, total_tokens: 3, input_tokens_details: { text_tokens: 1, image_tokens: 0 } };
	const { fetcher } = responder(() =>
		json({ created: 1_700_000_000, data: [{ b64_json: b64(bytes) }], usage }),
	);
	const result = await runImages(
		{ action: "generate", prompt: "p", metadata: true },
		config(),
		{ cwd },
		fetcher,
	);
	assert.equal(result.files.length, 1);
	const sidecar = JSON.parse(await readFile(`${result.files[0].path}.json`, "utf8"));
	assert.equal(sidecar.request.prompt, "p");
	assert.deepEqual(sidecar.usage, usage);
	assert.equal(sidecar.output_format, "png");
	const text = JSON.stringify(sidecar);
	assert.ok(!text.includes(KEY));
	assert.ok(!text.includes(bytes.toString("base64")));

	const plain = await runImages(
		{ action: "generate", prompt: "p" },
		config(),
		{ cwd },
		fetcher,
	);
	await assert.rejects(readFile(`${plain.files[0].path}.json`, "utf8"), /ENOENT/);
});

test("generation is rejected for missing key or bad cwd", async (t) => {
	const cwd = await workspace(t);
	const { fetcher, calls } = responder(() =>
		json({ created: 1, data: [{ b64_json: b64(png(4, 4)) }] }),
	);
	await assert.rejects(
		runImages({ action: "generate", prompt: "p" }, { apiKey: "  " }, { cwd }, fetcher),
		/missing OpenAI API key/,
	);
	await assert.rejects(
		runImages({ action: "generate", prompt: "p" }, config(), { cwd: "" }, fetcher),
		/context.cwd/,
	);
	await assert.rejects(
		runImages({ action: "nope", prompt: "p" }, config(), { cwd }, fetcher),
		/action must be/,
	);
	assert.equal(calls.length, 0);
});

test("detectImage understands all supported containers", () => {
	assert.deepEqual(detectImage(png(3, 5)), { format: "png", width: 3, height: 5 });
	assert.deepEqual(detectImage(jpeg(7, 9)), { format: "jpeg", width: 7, height: 9 });
	assert.deepEqual(detectImage(webp(11, 13)), { format: "webp", width: 11, height: 13 });
	assert.deepEqual(detectImage(gif(15, 17)), { format: "gif", width: 15, height: 17 });
	assert.equal(detectImage(svg(2, 4))?.format, "svg");
	assert.equal(detectImage(svg(2, 4))?.width, 2);
	assert.equal(detectImage(Buffer.from("hello")), undefined);
	assert.equal(basename("x.png"), "x.png");
});