#!/usr/bin/env node

import { buildIndex } from "./search/indexer.ts";
import { formatSearchResults, searchCode } from "./search/search.ts";

function printUsage(): void {
	console.log(`Usage:
  bm25-code-search index [repo] [--db <path>] [--no-gitignore]
  bm25-code-search search [repo] <query> [--db <path>] [--limit <n>] [--path <file-or-dir>]

Examples:
  bm25-code-search index .
  bm25-code-search search . "organization role authorization"
`);
}

function takeOption(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	if (index < 0) return undefined;
	const value = args[index + 1];
	if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
	args.splice(index, 2);
	return value;
}

function removeFlag(args: string[], name: string): boolean {
	const index = args.indexOf(name);
	if (index < 0) return false;
	args.splice(index, 1);
	return true;
}

async function runIndex(args: string[]): Promise<void> {
	const dbPath = takeOption(args, "--db");
	const respectGitignore = !removeFlag(args, "--no-gitignore");
	const repoPath = args.shift() ?? ".";
	if (args.length > 0) throw new Error(`Unknown arguments: ${args.join(" ")}`);

	const result = await buildIndex(repoPath, { dbPath, respectGitignore });
	console.log(`Indexed ${result.fileCount} files into ${result.dbPath} (${result.chunkCount} chunks).`);
	if (result.skippedFiles.length > 0) {
		console.warn(`Skipped ${result.skippedFiles.length} files:`);
		for (const path of result.skippedFiles) console.warn(`  ${path}`);
	}
}

async function runSearch(args: string[]): Promise<void> {
	const dbPath = takeOption(args, "--db");
	const limitValue = takeOption(args, "--limit");
	const path = takeOption(args, "--path");
	const limit = limitValue === undefined ? undefined : Number(limitValue);
	if (limitValue !== undefined && (limit === undefined || !Number.isInteger(limit) || limit < 1)) {
		throw new Error(`--limit must be a positive integer (received ${limitValue})`);
	}

	const repoPath = args.shift() ?? ".";
	const query = args.join(" ").trim();
	if (!query) throw new Error("search requires a query");

	const results = searchCode({ repoPath, dbPath, query, limit, path });
	console.log(formatSearchResults(query, results));
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const command = args.shift();
	if (!command || command === "--help" || command === "-h") {
		printUsage();
		return;
	}

	switch (command) {
		case "index":
			await runIndex(args);
			return;
		case "search":
			await runSearch(args);
			return;
		default:
			throw new Error(`Unknown command: ${command}`);
	}
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
});
