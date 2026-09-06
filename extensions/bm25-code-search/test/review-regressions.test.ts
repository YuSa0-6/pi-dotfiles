import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";
import { Effect } from "effect";
import { withCodeIndex } from "../src/db/resource.ts";
import { IncompatibleIndexError, resolveIndexPath, SQLiteCodeIndex } from "../src/db/sqlite.ts";
import { runSync } from "../src/effects.ts";
import { buildIndex, ensureIndex, scanRepositoryWithStats } from "../src/search/indexer.ts";
import { formatSearchResults, MAX_OUTPUT_BYTES, searchCode, snippetWindow } from "../src/search/search.ts";
import { normalizeText } from "../src/search/tokenizer.ts";

const exec = promisify(execFile);
async function fixture(use: (root: string) => Promise<void>) {
	const root = await mkdtemp(join(tmpdir(), "bm25-review-"));
	try {
		await use(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

test("Git subdirectory paths are cwd-relative; pathspec metacharacters are literal", () =>
	fixture(async (root) => {
		await exec("git", ["init", "-q", root]);
		const target = join(root, "packages/widget[1]");
		await mkdir(join(target, "src"), { recursive: true });
		await writeFile(join(target, "src/entry.ts"), "export const nestedNeedle = true;");
		const scan = await scanRepositoryWithStats(target);
		assert.equal(scan.usedGitFileList, true);
		assert.deepEqual(
			scan.files.map((f) => f.path),
			["src/entry.ts"],
		);
		await buildIndex(target);
		const [result] = searchCode({ repoPath: target, query: "nestedNeedle" });
		assert.equal(result.path, "src/entry.ts");
		assert.match(await readFile(join(target, result.path), "utf8"), /nestedNeedle/);
	}));

test("bm25ignore applies to tracked files, and oversized files are skipped", () =>
	fixture(async (root) => {
		await exec("git", ["init", "-q", root]);
		await writeFile(join(root, "keep.ts"), "export const keep = true;");
		await writeFile(join(root, "answers.json"), '{"answer":"generated"}');
		await writeFile(join(root, "huge.ts"), "x".repeat(200));
		await exec("git", ["-C", root, "add", "."]);
		await writeFile(join(root, ".bm25ignore"), "answers.json\n");
		const scan = await scanRepositoryWithStats(root, { respectGitignore: false, maxFileBytes: 100 });
		assert.deepEqual(
			scan.files.map((f) => f.path),
			["keep.ts"],
		);
		assert.ok(scan.skippedFiles.includes("huge.ts"));
	}));

test("Git-listed files cannot escape through a symlinked parent", () =>
	fixture(async (root) => {
		const repo = join(root, "repo");
		await mkdir(join(repo, "src"), { recursive: true });
		await mkdir(join(root, "outside"));
		await writeFile(join(repo, "src/file.ts"), "tracked");
		await writeFile(join(root, "outside/file.ts"), "must not be indexed");
		await exec("git", ["init", "-q", repo]);
		await exec("git", ["-C", repo, "add", "."]);
		await rm(join(repo, "src"), { recursive: true });
		await symlink(join(root, "outside"), join(repo, "src"));
		const scan = await scanRepositoryWithStats(repo);
		assert.equal(scan.files.length, 0);
		assert.deepEqual(scan.skippedFiles, ["src/file.ts"]);
	}));

test("concurrent ensureIndex publishes one complete index and cleans staging directories", () =>
	fixture(async (root) => {
		await writeFile(join(root, "entry.ts"), "export const publishNeedle = true;");
		const results = await Promise.all(Array.from({ length: 4 }, () => ensureIndex(root)));
		assert.equal(results.filter((r) => r.created).length, 1);
		assert.equal(searchCode({ repoPath: root, query: "publishNeedle" }).length, 1);
		assert.ok(!(await readdir(join(root, ".pi"))).some((name) => name.startsWith(".bm25-build-")));
	}));

test("failed first rebuild leaves no visible index or staging directory", () =>
	fixture(async (root) => {
		await writeFile(join(root, "entry.ts"), "export const entry = true;");
		const original = SQLiteCodeIndex.prototype.rebuild;
		try {
			SQLiteCodeIndex.prototype.rebuild = () => {
				throw new Error("simulated insertion failure");
			};
			await assert.rejects(buildIndex(root), /simulated insertion failure/);
			assert.equal(existsSync(resolveIndexPath(root)), false);
			assert.deepEqual(await readdir(join(root, ".pi")), []);
		} finally {
			SQLiteCodeIndex.prototype.rebuild = original;
		}
	}));

test("Effect releases the database on failure and preserves the original error", () => {
	let captured: SQLiteCodeIndex | undefined;
	const expected = new Error("query failed");
	assert.throws(
		() =>
			runSync(
				withCodeIndex(":memory:", {}, (db) => {
					captured = db;
					throw expected;
				}),
			),
		(error) => error === expected,
	);
	assert.throws(() => captured?.search("anything"), /already closed/);
	assert.equal(runSync(Effect.succeed(42)), 42);
});

test("old index is not silently reused; explicit rebuild migrates FTS tokenizer", () =>
	fixture(async (root) => {
		await writeFile(join(root, "entry.ts"), "export const runTask = true;");
		await buildIndex(root);
		const db = new DatabaseSync(resolveIndexPath(root));
		db.exec(
			"UPDATE index_metadata SET value = '1' WHERE key = 'index_version'; DROP TABLE chunks_fts; CREATE VIRTUAL TABLE chunks_fts USING fts5(path, content, normalized_content);",
		);
		db.close();
		assert.equal((await ensureIndex(root)).created, false, "startup must still not rebuild existing indexes");
		assert.throws(() => searchCode({ repoPath: root, query: "running" }), IncompatibleIndexError);
		await buildIndex(root);
		assert.match(searchCode({ repoPath: root, query: "running" })[0].snippet, /runTask/);
	}));

test("path filtering is literal, bounded to the repo, and applied before LIMIT", () =>
	fixture(async (root) => {
		for (const dir of ["src/a_%", "src/a_%-neighbor", "other"]) {
			await mkdir(join(root, dir), { recursive: true });
			for (let i = 0; i < 8; i++) await writeFile(join(root, dir, `${i}.ts`), "export const scopedNeedle = true;");
		}
		await buildIndex(root);
		const results = searchCode({ repoPath: root, query: "scopedNeedle", path: "@src/a_%" });
		assert.equal(results.length, 5);
		assert.ok(results.every((r) => r.path.startsWith("src/a_%/")));
		assert.throws(() => searchCode({ repoPath: root, query: "scopedNeedle", path: "../" }), /inside/);
	}));

test("normalization preserves TF; single compound identifiers do not match one common part", () => {
	assert.equal(
		normalizeText("getUser getUser")
			.split(" ")
			.filter((t) => t === "user").length,
		2,
	);
	const index = new SQLiteCodeIndex(":memory:");
	try {
		index.rebuild([
			{ id: "one", path: "src/HTTPServer.ts", startLine: 1, endLine: 1, content: "function getOrder() {}" },
		]);
		assert.equal(index.search("getUserProfile").length, 0);
		assert.equal(index.search("server")[0]?.path, "src/HTTPServer.ts");
	} finally {
		index.close();
	}
});

test("byte clipping retains a late match and valid line ranges", () => {
	const content = [
		"padding".repeat(80),
		"padding".repeat(80),
		`${"😀".repeat(400)} RareNeedle ${"tail".repeat(300)}`,
	].join("\n");
	const result = snippetWindow(content, ["rareneedle"], 16);
	assert.match(result.snippet, /RareNeedle/);
	assert.ok(result.lines > 0);
	assert.ok(result.offset + result.lines <= 3);
	assert.ok(Buffer.byteLength(result.snippet) <= 900);
	assert.equal(Buffer.from(result.snippet).toString("utf8"), result.snippet, "no broken surrogate pairs");
	assert.equal(result.shortened, true);
	assert.ok(Buffer.byteLength(formatSearchResults("x".repeat(10000), [])) <= MAX_OUTPUT_BYTES);
});
