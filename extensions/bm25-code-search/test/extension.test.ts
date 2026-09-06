import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { resolveIndexPath } from "../src/db/sqlite.ts";
import extension from "../src/extension.ts";

type Handler = (event: unknown, context: unknown) => unknown;

test("session_start creates a missing index before search_code is used", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-bm25-extension-"));
	try {
		await mkdir(join(root, "src"), { recursive: true });
		await writeFile(join(root, "src", "authorization.ts"), "export const authorizeOrganization = true;\n");

		const handlers = new Map<string, Handler[]>();
		const api = {
			on(event: string, handler: Handler): void {
				const registered = handlers.get(event) ?? [];
				registered.push(handler);
				handlers.set(event, registered);
			},
			registerTool(): void {
				// Tool registration is not relevant to this lifecycle test.
			},
		} as unknown as ExtensionAPI;

		extension(api);
		const sessionStart = handlers.get("session_start")?.[0];
		assert.ok(sessionStart, "extension should register a session_start handler");
		assert.equal(existsSync(resolveIndexPath(root)), false);

		await sessionStart({ type: "session_start", reason: "startup" }, { cwd: root, hasUI: false });

		assert.equal(existsSync(resolveIndexPath(root)), true);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
