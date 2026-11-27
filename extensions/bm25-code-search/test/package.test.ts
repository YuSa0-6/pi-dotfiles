import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import extension from "../src/extension.ts";

const packageRoot = new URL("../../../", import.meta.url);

test("pi package exposes the worker and BM25 entry points with runtime dependencies", async () => {
	const manifest = JSON.parse(await readFile(new URL("package.json", packageRoot), "utf8"));
	assert.deepEqual(manifest.pi.extensions, [
		"./extensions/worker/index.ts",
		"./extensions/bm25-code-search/src/extension.ts",
	]);
	for (const entry of manifest.pi.extensions) await access(new URL(entry, packageRoot));
	await access(new URL("extensions/worker/rules.md", packageRoot));
	await access(new URL(manifest.bin["bm25-code-search"], packageRoot));
	assert.ok(manifest.dependencies.effect);
	assert.equal(manifest.peerDependencies.typebox, "*");
	assert.equal(manifest.peerDependencies["@earendil-works/pi-coding-agent"], "*");
	assert.equal(manifest.dependencies["@earendil-works/pi-coding-agent"], undefined);
});

test("packaged Node CLI indexes and searches a separate worktree directory", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-dotfiles-cli-"));
	try {
		await writeFile(join(root, "authorization.ts"), "export const authorizeOrganization = true;\n");
		const cli = fileURLToPath(new URL("extensions/bm25-code-search/bin/bm25-code-search.mjs", packageRoot));
		const indexed = execFileSync("node", [cli, "index", root], { encoding: "utf8" });
		assert.match(indexed, /Indexed 1 files/);
		const output = execFileSync("node", [cli, "search", root, "authorizeOrganization"], { encoding: "utf8" });
		assert.match(output, /authorization\.ts/);
		assert.match(output, /authorizeOrganization/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("registered search_code executes against the session cwd without a model call", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-dotfiles-tool-"));
	try {
		await writeFile(join(root, "authorization.ts"), "export const authorizeOrganization = true;\n");
		type Handler = (event: unknown, context: unknown) => unknown;
		const handlers = new Map<string, Handler[]>();
		let tool: Parameters<ExtensionAPI["registerTool"]>[0] | undefined;
		const api = {
			on(event: string, handler: Handler) {
				const registered = handlers.get(event) ?? [];
				registered.push(handler);
				handlers.set(event, registered);
			},
			registerTool(definition: Parameters<ExtensionAPI["registerTool"]>[0]) {
				tool = definition;
			},
		} as unknown as ExtensionAPI;
		extension(api);
		assert.ok(tool);
		assert.equal(tool.name, "search_code");
		const context = { cwd: root, hasUI: false } as ExtensionToolContext;
		for (const handler of handlers.get("session_start") ?? []) {
			await handler({ type: "session_start", reason: "startup" }, context);
		}
		const result = await tool.execute("search-1", { query: "authorizeOrganization" }, undefined, undefined, context);
		assert.ok(result.content.some((block) => block.type === "text" && block.text.includes("authorization.ts")));
		const controller = new AbortController();
		controller.abort();
		await assert.rejects(
			tool.execute("search-2", { query: "authorizeOrganization" }, controller.signal, undefined, context),
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
