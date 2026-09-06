import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { withCodeIndex } from "../db/resource.ts";
import { MAX_RESULTS, resolveIndexPath } from "../db/sqlite.ts";
import { runSync } from "../effects.ts";
import { tokenize } from "./tokenizer.ts";
import type { SearchResult } from "./types.ts";

export const DEFAULT_SNIPPET_LINES = 16;
export const MAX_SNIPPET_LINES = 40;
export const DEFAULT_RESULTS = 5;
export const MAX_OUTPUT_BYTES = 4_000;
const MAX_SNIPPET_BYTES = 900;

export interface SearchCodeOptions {
	query: string;
	repoPath?: string;
	dbPath?: string;
	limit?: number;
	snippetLines?: number;
	/** Literal file or directory, relative to repoPath; not a glob. */
	path?: string;
}

export class SearchIndexNotFoundError extends Error {
	readonly dbPath: string;
	constructor(dbPath: string) {
		super(`BM25 index not found at ${dbPath}. Run "bm25-code-search index ." first.`);
		this.name = "SearchIndexNotFoundError";
		this.dbPath = dbPath;
	}
}

function bounded(value: number, fallback: number, maximum: number): number {
	return Math.min(maximum, Math.max(1, Number.isFinite(value) ? Math.floor(value) : fallback));
}

function clipBytes(text: string, bytes: number): string {
	if (Buffer.byteLength(text) <= bytes) return text;
	let output = "";
	for (const character of text) {
		if (Buffer.byteLength(output + character) > bytes - 3) break;
		output += character;
	}
	return `${output}...`;
}

/** Find a small contiguous window covering the most distinct query terms.
 * This selects display context, not document ranking (which remains BM25).
 */
export function snippetWindow(
	content: string,
	queryTerms: readonly string[],
	maxLines = DEFAULT_SNIPPET_LINES,
	maxBytes = MAX_SNIPPET_BYTES,
) {
	const lines = content.replace(/\r\n?/gu, "\n").split("\n");
	const size = bounded(maxLines, DEFAULT_SNIPPET_LINES, MAX_SNIPPET_LINES);
	const byteBudget = Math.max(32, bounded(maxBytes, MAX_SNIPPET_BYTES, MAX_SNIPPET_BYTES));
	const lineBudget = Math.min(300, byteBudget);
	const wanted = new Set(queryTerms);
	const priority = [...wanted].sort((a, b) => b.length - a.length);
	// Clip BEFORE selecting a window, and center long lines on an actual match.
	// Otherwise the best-scoring evidence can disappear after byte truncation.
	const clipped = lines.map((line) => {
		if (Buffer.byteLength(line) <= lineBudget) return line;
		const lower = line.toLowerCase();
		const anchor = priority.map((term) => lower.indexOf(term)).find((index) => index >= 0) ?? 0;
		let begin = Math.max(0, anchor - 40);
		// slice() uses UTF-16 offsets; never start inside an emoji surrogate pair.
		if (begin > 0 && line.charCodeAt(begin) >= 0xdc00 && line.charCodeAt(begin) <= 0xdfff) begin--;
		return clipBytes(`${begin ? "..." : ""}${line.slice(begin)}`, lineBudget);
	});
	const hits = clipped.map((line) => tokenize(line).filter((term) => wanted.has(term)));
	let best = -Infinity;
	let window = { snippet: "", offset: 0, lines: 1, shortened: false };
	for (let start = 0; start < lines.length; start++) {
		const selected: string[] = [];
		const terms: string[] = [];
		let bytes = 0;
		let shortened = false;
		for (let i = start; i < Math.min(lines.length, start + size); i++) {
			const cost = Buffer.byteLength(clipped[i]) + (selected.length ? 1 : 0);
			if (bytes + cost > byteBudget) {
				shortened = true;
				break;
			}
			terms.push(...hits[i]);
			selected.push(clipped[i]);
			bytes += cost;
			shortened ||= clipped[i] !== lines[i];
		}
		const anchor = priority.find((term) => terms.includes(term));
		const firstHit = hits
			.slice(start, start + selected.length)
			.findIndex((lineHits) => anchor !== undefined && lineHits.includes(anchor));
		const distance = firstHit < 0 ? start : Math.abs(firstHit - Math.floor(selected.length / 3));
		// Repeating generic words must not crowd out the distinctive identifier.
		const score = new Set(terms).size * 1000 + selected.length - distance / 100;
		if (score > best) {
			best = score;
			window = { snippet: selected.join("\n"), offset: start, lines: selected.length, shortened };
		}
	}
	return window;
}

export function createSnippet(
	content: string,
	queryTerms: readonly string[],
	maxLines = DEFAULT_SNIPPET_LINES,
): string {
	return snippetWindow(content, queryTerms, maxLines).snippet;
}

export function searchCode(options: SearchCodeOptions): SearchResult[] {
	const repoPath = resolve(options.repoPath ?? process.cwd());
	const dbPath = resolveIndexPath(repoPath, options.dbPath);
	if (!existsSync(dbPath)) throw new SearchIndexNotFoundError(dbPath);
	const query = options.query.trim();
	if (!query) return [];
	if (query.length > 500) throw new Error("Search query must be at most 500 characters");
	const limit = bounded(options.limit ?? DEFAULT_RESULTS, DEFAULT_RESULTS, MAX_RESULTS);
	const scope = normalizeSearchPath(repoPath, options.path);
	return runSync(
		withCodeIndex(dbPath, { readOnly: true }, (index) => {
			const results: SearchResult[] = [];
			const terms = tokenize(query);
			// Retrieve extra candidates internally; do not send them to the LLM.
			for (const candidate of index.searchCandidates(query, 30, { path: scope })) {
				// Do not throw away weak matches: keep their locations, but spend fewer
				// bytes on them. Scores are query-local, not confidence probabilities.
				const weak = results.length > 0 && candidate.score < results[0].score * 0.5;
				const secondary = results.length >= 3;
				const window = snippetWindow(
					candidate.content,
					candidate.matchTerms?.length ? candidate.matchTerms : terms,
					options.snippetLines ?? (weak ? 1 : secondary ? 4 : DEFAULT_SNIPPET_LINES),
					weak ? 150 : secondary ? 300 : MAX_SNIPPET_BYTES,
				);
				const startLine = candidate.startLine + window.offset;
				const endLine = startLine + window.lines - 1;
				// Fixed chunks overlap. Suppress results displaying the same lines,
				// but retain independent evidence from another part of the same file.
				if (results.some((r) => r.path === candidate.path && r.startLine <= endLine && startLine <= r.endLine))
					continue;
				results.push({
					path: candidate.path,
					startLine,
					endLine,
					score: candidate.score,
					snippet: window.snippet,
					shortened: window.shortened,
				});
				if (results.length === limit) break;
			}
			return results;
		}),
	);
}

export function normalizeSearchPath(repoPath: string, path?: string): string {
	if (!path) return "";
	const normalized = relative(repoPath, resolve(repoPath, path.replace(/^@/u, "")));
	if (normalized === ".." || normalized.startsWith(`..${sep}`) || isAbsolute(normalized)) {
		throw new Error("Search path must be inside the indexed repository");
	}
	return normalized.split(sep).join("/");
}

export function formatSearchResults(query: string, results: readonly SearchResult[]): string {
	if (!results.length) return `No code matches found for: ${clipBytes(query, 500)}`;
	const header = "Indexed excerpts (may be stale):\n";
	let output = header;
	for (const result of results) {
		const block = `${result.path}:${result.startLine}-${result.endLine} score: ${result.score.toPrecision(3)}${result.shortened ? " [clipped; read source]" : ""}\n${result.snippet}\n\n`;
		if (Buffer.byteLength(output + block) > MAX_OUTPUT_BYTES - 100) {
			output += "[Additional results omitted to keep output small; narrow the query.]";
			break;
		}
		output += block;
	}
	return output.trimEnd();
}
