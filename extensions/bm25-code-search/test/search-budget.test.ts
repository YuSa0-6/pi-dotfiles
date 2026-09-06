import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RunMeasurement } from "../src/measurement.ts";
import { buildIndex } from "../src/search/indexer.ts";
import { createSnippet, formatSearchResults, MAX_OUTPUT_BYTES, searchCode } from "../src/search/search.ts";

test("default / maximum 5, snippets use exact source line ranges", async () => {
	const root = await mkdtemp(join(tmpdir(), "bm25-budget-"));
	try {
		const lines = Array.from({ length: 140 }, (_, i) =>
			i === 69
				? "function authorizeOrganization() {"
				: i === 70
					? "  return true;"
					: i === 71
						? "}"
						: `// padding ${i}`,
		);
		for (let i = 0; i < 7; i++) await writeFile(join(root, `file${i}.ts`), lines.join("\n"));
		await buildIndex(root);
		assert.equal(searchCode({ repoPath: root, query: "authorize organization" }).length, 5);
		const results = searchCode({ repoPath: root, query: "authorize organization", limit: 99 });
		assert.equal(results.length, 5);
		for (const result of results) {
			assert.equal(result.snippet, lines.slice(result.startLine - 1, result.endLine).join("\n"));
			assert.ok(result.endLine - result.startLine < 16);
			assert.match(result.snippet, /return true/);
		}
		assert.equal(new Set(results.map((r) => r.path)).size, 5, "overlapping chunks must not consume multiple results");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("UTF-8 long lines and tool output have hard byte limits", () => {
	const snippet = createSnippet(`${"有効期限".repeat(500)}\n`.repeat(80), ["有効"]);
	assert.ok(Buffer.byteLength(snippet) <= 1800);
	assert.ok(!snippet.includes("\uFFFD"));
	const output = formatSearchResults(
		"有効",
		Array.from({ length: 5 }, (_, i) => ({
			path: `file${i}.ts`,
			startLine: 1,
			endLine: 5,
			snippet,
			score: 0.000001,
		})),
	);
	assert.ok(Buffer.byteLength(output) <= MAX_OUTPUT_BYTES);
	assert.match(output, /score: 0\.000001/);
});

test("measure only finalized usage, include both cache categories, do not infer task success", () => {
	const measurement = new RunMeasurement();
	const message = {
		role: "assistant",
		usage: { input: 100, cacheRead: 200, cacheWrite: 30, output: 10 },
		content: [{ type: "text", text: "answer" }],
		stopReason: "stop",
	};
	measurement.accept({ type: "message_update", message }, "/repo");
	measurement.accept({ type: "message_end", message }, "/repo");
	measurement.accept({ type: "agent_end", messages: [message] }, "/repo");
	const call = { type: "tool_execution_start", toolCallId: "r1", toolName: "read", args: { path: "@src/a.ts" } };
	measurement.accept(call, "/repo");
	measurement.accept(call, "/repo");
	measurement.accept(
		{
			type: "tool_execution_end",
			toolCallId: "r1",
			isError: false,
			result: { content: [{ type: "text", text: "abc" }] },
		},
		"/repo",
	);
	const stats = measurement.snapshot();
	assert.equal(stats.totalInputTokens, 330);
	assert.equal(stats.outputTokens, 10);
	assert.equal(stats.toolCallCount, 1);
	assert.equal(stats.toolOutputBytes, 3);
	assert.deepEqual(stats.filesRead, ["/repo/src/a.ts"]);
	assert.equal(stats.taskCompleted, null);
});
