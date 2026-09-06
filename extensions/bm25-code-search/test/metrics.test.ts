import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { RunMeasurement } from "../src/measurement.ts";
import { registerMetrics } from "../src/metrics.ts";

test("replayed tool completion is counted once; malformed usage is not silently trusted", () => {
	const measurement = new RunMeasurement();
	measurement.accept(
		{ type: "tool_execution_start", toolCallId: "x", toolName: "read", args: { path: "a.ts" } },
		"/repo",
	);
	const end = {
		type: "tool_execution_end",
		toolCallId: "x",
		isError: true,
		result: { content: [{ type: "text", text: "failed" }] },
	};
	measurement.accept(end, "/repo");
	measurement.accept({ ...end }, "/repo");
	assert.equal(measurement.snapshot().toolErrors, 1);
	assert.equal(measurement.snapshot().toolOutputBytes, 6);
	assert.deepEqual(measurement.snapshot().filesRead, []);
	measurement.accept({ type: "message_end", message: { role: "assistant", usage: { input: -5 } } }, "/repo");
	assert.equal(measurement.snapshot().usageComplete, false);
	assert.equal(measurement.snapshot().totalInputTokens, 0);
});

test("Extension compaction hook marks local task usage incomplete", async () => {
	const root = await mkdtemp(join(tmpdir(), "bm25-metrics-"));
	type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
	const handlers = new Map<string, Handler>();
	const api = { on: (event: string, handler: Handler) => handlers.set(event, handler) } as unknown as ExtensionAPI;
	const ctx = {
		cwd: root,
		hasUI: false,
		sessionManager: { getSessionId: () => "test" },
	} as unknown as ExtensionContext;
	try {
		registerMetrics(api);
		await handlers.get("before_agent_start")?.({}, ctx);
		await handlers.get("session_compact")?.({ type: "session_compact" }, ctx);
		await handlers.get("agent_settled")?.({}, ctx);
		const record = JSON.parse(await readFile(join(root, ".pi/bm25-code-search-metrics.jsonl"), "utf8"));
		assert.equal(record.compactions, 1);
		assert.equal(record.usageComplete, false);
		assert.equal(record.taskCompleted, null);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
