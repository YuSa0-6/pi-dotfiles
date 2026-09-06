import assert from "node:assert/strict";
import test from "node:test";
import { SQLiteCodeIndex } from "../src/db/sqlite.ts";

const chunk = (id: string, content: string, path = "file.ts") => ({ id, content, path, startLine: 1, endLine: 1 });

test("a failed full rebuild preserves the previous committed FTS index", () => {
	const index = new SQLiteCodeIndex(":memory:");
	try {
		index.rebuild([chunk("old", "previous")]);
		assert.throws(() => index.rebuild([chunk("duplicate", "replacement"), chunk("duplicate", "replacement")]));
		assert.equal(index.search("previous")[0]?.id, "old");
		assert.equal(index.search("replacement").length, 0);
		index.rebuild([chunk("new", "replacement")]);
		assert.equal(index.search("previous").length, 0);
		assert.equal(index.search("replacement")[0]?.id, "new");
	} finally {
		index.close();
	}
});

test("BM25 path matches outweigh equal content matches; public results stay bounded", () => {
	const index = new SQLiteCodeIndex(":memory:");
	try {
		index.rebuild([
			chunk("path", "const value = true", "authorization.ts"),
			chunk("body", "const authorization = true", "other.ts"),
			...Array.from({ length: 10 }, (_, i) => chunk(`extra${i}`, "const authorization = false", `extra${i}.ts`)),
		]);
		assert.equal(index.search("authorization")[0]?.id, "path");
		assert.equal(index.search("authorization", 100).length, 5);
		assert.equal(index.searchCandidates("authorization", 100).length, 12);
	} finally {
		index.close();
	}
});
