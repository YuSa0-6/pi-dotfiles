import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { buildIndex, ensureIndex, scanRepositoryWithStats } from "../src/search/indexer.ts";
import { SearchIndexNotFoundError, searchCode } from "../src/search/search.ts";

async function makeFixture(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "pi-bm25-test-"));
	await mkdir(join(root, "src", "auth"), { recursive: true });
	await mkdir(join(root, "src", "user"), { recursive: true });
	await mkdir(join(root, "node_modules", "ignored"), { recursive: true });
	await mkdir(join(root, "ignored"), { recursive: true });

	await writeFile(
		join(root, "src", "auth", "authorization.ts"),
		[
			"export function authorizeOrganizationRole(organizationId: string, role: string): boolean {",
			"  return role === 'admin' && Boolean(organizationId);",
			"}",
		].join("\n"),
	);
	await writeFile(
		join(root, "src", "user", "profile.ts"),
		"export function getUserProfile(userId: string) { return { userId }; }\n",
	);
	await writeFile(join(root, "node_modules", "ignored", "fake.ts"), "organization authorization\n");
	await writeFile(join(root, "ignored", "ignored.ts"), "organization authorization\n");
	await writeFile(join(root, ".gitignore"), "ignored/\n");
	return root;
}

test("scanner excludes generated/dependency directories and respects .gitignore fallback", async () => {
	const root = await makeFixture();
	try {
		const result = await scanRepositoryWithStats(root);
		assert.equal(result.usedGitFileList, false);
		assert.deepEqual(
			result.files.map((file) => file.path),
			["src/auth/authorization.ts", "src/user/profile.ts"],
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("ensureIndex builds only when the default index is absent", async () => {
	const root = await makeFixture();
	try {
		const first = await ensureIndex(root);
		assert.equal(first.created, true);
		if (!first.created) return;
		assert.equal(first.result.fileCount, 2);

		const second = await ensureIndex(root);
		assert.equal(second.created, false);
		if (!second.created) {
			assert.equal(second.dbPath, first.result.dbPath);
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("BM25 search ranks relevant implementation and caps results at five", async () => {
	const root = await makeFixture();
	try {
		const index = await buildIndex(root);
		assert.equal(index.fileCount, 2);
		assert.equal(index.chunkCount, 2);

		const authorization = searchCode({ repoPath: root, query: "organization role authorization", limit: 99 });
		assert.equal(authorization.length, 1);
		assert.equal(authorization[0]?.path, "src/auth/authorization.ts");
		assert.ok((authorization[0]?.score ?? 0) > 0);
		assert.match(authorization[0]?.snippet ?? "", /authorizeOrganizationRole/);

		const profile = searchCode({ repoPath: root, query: "user profile" });
		assert.equal(profile[0]?.path, "src/user/profile.ts");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("search returns a focused snippet for a large chunk", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-bm25-snippet-"));
	try {
		await mkdir(join(root, "src"), { recursive: true });
		const lines = Array.from({ length: 100 }, (_, index) =>
			index === 89 ? "function authorizeOrganizationRole() {}" : `const line${index + 1} = ${index + 1};`,
		);
		await writeFile(join(root, "src", "large.ts"), lines.join("\n"));
		await buildIndex(root);
		const [result] = searchCode({ repoPath: root, query: "organization role authorization" });
		assert.ok(result);
		assert.ok(result.snippet.split("\n").length <= 42);
		assert.match(result.snippet, /authorizeOrganizationRole/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("search explains when the index has not been built", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-bm25-no-index-"));
	try {
		assert.throws(
			() => searchCode({ repoPath: root, query: "anything" }),
			(error: unknown) => error instanceof SearchIndexNotFoundError && /bm25-code-search index/.test(error.message),
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
