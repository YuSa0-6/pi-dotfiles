import assert from "node:assert/strict";
import test from "node:test";

import { chunkContent } from "../src/search/chunker.ts";

function numberedLines(count: number): string {
	return Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");
}

test("chunker uses 80 lines with 20 lines of overlap", () => {
	const chunks = chunkContent("src/example.ts", numberedLines(200));

	assert.deepEqual(
		chunks.map(({ startLine, endLine }) => [startLine, endLine]),
		[
			[1, 80],
			[61, 140],
			[121, 200],
		],
	);
	assert.match(chunks[1]?.content ?? "", /^line 61/);
});

test("chunker handles CRLF and does not create an extra trailing line", () => {
	const chunks = chunkContent("file.ts", "one\r\ntwo\r\nthree\r\n", { chunkSize: 2, overlap: 1 });
	assert.deepEqual(
		chunks.map(({ startLine, endLine }) => [startLine, endLine]),
		[
			[1, 2],
			[2, 3],
		],
	);
});
