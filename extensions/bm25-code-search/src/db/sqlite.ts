import { mkdirSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { buildFtsMatchQuery, normalizeText } from "../search/tokenizer.ts";
import type { CodeChunk } from "../search/types.ts";

export const DEFAULT_INDEX_RELATIVE_PATH = ".pi/bm25-code-search.sqlite";
export const MAX_RESULTS = 5;
export const INDEX_VERSION = "2";
export interface CandidateOptions {
	path?: string;
}

export class IncompatibleIndexError extends Error {
	constructor() {
		super(
			'BM25 index needs a full rebuild: run "bm25-code-search index ." (or "bun run code-search index ." in the package directory).',
		);
		this.name = "IncompatibleIndexError";
	}
}

export function resolveIndexPath(repoPath: string, dbPath?: string): string {
	if (dbPath === ":memory:") return dbPath;
	if (dbPath && isAbsolute(dbPath)) return resolve(dbPath);
	return resolve(repoPath, dbPath ?? DEFAULT_INDEX_RELATIVE_PATH);
}

export interface RankedChunk {
	matchTerms?: string[];
	id: string;
	path: string;
	startLine: number;
	endLine: number;
	content: string;
	score: number;
}

interface SearchRow {
	matches: string;
	id: string;
	path: string;
	startLine: number;
	endLine: number;
	content: string;
	score: number;
}

export interface RebuildMetadata {
	repoPath?: string;
	fileCount?: number;
}

const FTS_SCHEMA = `CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
	path, content, normalized_content,
	tokenize = 'porter unicode61 remove_diacritics 2'
);`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS chunks (
	rowid INTEGER PRIMARY KEY,
	id TEXT NOT NULL UNIQUE,
	path TEXT NOT NULL,
	start_line INTEGER NOT NULL,
	end_line INTEGER NOT NULL,
	content TEXT NOT NULL,
	normalized_content TEXT NOT NULL
);

${FTS_SCHEMA}

CREATE TABLE IF NOT EXISTS index_metadata (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL
);
`;

/**
 * Small synchronous SQLite wrapper. Node's built-in node:sqlite includes FTS5
 * in the Node version required by this PoC, so no native npm dependency is
 * needed.
 */
export class SQLiteCodeIndex {
	readonly dbPath: string;
	private readonly db: DatabaseSync;
	private readonly readOnly: boolean;
	private closed = false;

	constructor(dbPath: string, options: { readOnly?: boolean; journalMode?: "wal" | "delete" } = {}) {
		this.dbPath = dbPath === ":memory:" ? dbPath : resolve(dbPath);
		this.readOnly = options.readOnly ?? false;

		if (!this.readOnly && this.dbPath !== ":memory:") {
			mkdirSync(dirname(this.dbPath), { recursive: true });
		}

		this.db = new DatabaseSync(this.dbPath, { readOnly: this.readOnly });
		try {
			this.db.exec("PRAGMA busy_timeout = 5000;");
			if (!this.readOnly) {
				this.db.exec(options.journalMode === "delete" ? "PRAGMA journal_mode = DELETE;" : "PRAGMA journal_mode = WAL;");
				this.db.exec(SCHEMA);
			}
		} catch (error) {
			this.db.close();
			throw error;
		}
	}

	rebuild(chunks: readonly CodeChunk[], metadata: RebuildMetadata = {}): void {
		this.assertOpen();
		if (this.readOnly) throw new Error("Cannot rebuild a read-only code index");

		this.db.exec("BEGIN IMMEDIATE;");
		try {
			// Full rebuild also migrates the tokenizer atomically. Rollback restores
			// the previous schema and rows if any insertion fails.
			this.db.exec(`DROP TABLE IF EXISTS chunks_fts; ${FTS_SCHEMA}`);
			const insertChunk = this.db.prepare(
				`INSERT INTO chunks(rowid, id, path, start_line, end_line, content, normalized_content)
				 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			);
			const insertFts = this.db.prepare(
				`INSERT INTO chunks_fts(rowid, path, content, normalized_content) VALUES (?, ?, ?, ?)`,
			);
			const upsertMetadata = this.db.prepare(
				`INSERT INTO index_metadata(key, value) VALUES (?, ?)
				 ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
			);

			this.db.prepare("DELETE FROM chunks_fts").run();
			this.db.prepare("DELETE FROM chunks").run();
			this.db.prepare("DELETE FROM index_metadata").run();

			let rowid = 1;
			for (const chunk of chunks) {
				const normalizedContent = normalizeText(chunk.content);
				insertChunk.run(rowid, chunk.id, chunk.path, chunk.startLine, chunk.endLine, chunk.content, normalizedContent);
				insertFts.run(rowid, normalizeText(chunk.path), chunk.content, normalizedContent);
				rowid += 1;
			}

			upsertMetadata.run("index_version", INDEX_VERSION);
			upsertMetadata.run("indexed_at", new Date().toISOString());
			upsertMetadata.run("chunk_count", String(chunks.length));
			if (metadata.repoPath) upsertMetadata.run("repo_path", metadata.repoPath);
			if (metadata.fileCount !== undefined) upsertMetadata.run("file_count", String(metadata.fileCount));

			this.db.exec("COMMIT;");
		} catch (error) {
			try {
				this.db.exec("ROLLBACK;");
			} catch {
				// Preserve the original database error.
			}
			throw error;
		}
	}

	search(query: string, limit = MAX_RESULTS): RankedChunk[] {
		return this.searchCandidates(query, Math.min(MAX_RESULTS, limit));
	}

	/** Internal candidate pool; only bounded snippets are returned to the agent. */
	searchCandidates(query: string, limit = 30, options: CandidateOptions = {}): RankedChunk[] {
		this.assertOpen();
		const version = this.db.prepare("SELECT value FROM index_metadata WHERE key = 'index_version'").get() as
			| { value: string }
			| undefined;
		if (version?.value !== INDEX_VERSION) throw new IncompatibleIndexError();
		if (query.length > 500) throw new Error("Search query must be at most 500 characters");
		const matchQuery = buildFtsMatchQuery(query);
		if (!matchQuery) return [];

		const requestedLimit = Number.isFinite(limit) ? Math.floor(limit) : MAX_RESULTS;
		const boundedLimit = Math.min(30, Math.max(1, requestedLimit));
		const rows = this.db
			.prepare(
				`SELECT
					c.id AS id,
					c.path AS path,
					c.start_line AS startLine,
					c.end_line AS endLine,
					c.content AS content,
					highlight(chunks_fts, 2, '<mark>', '</mark>') AS matches,
					-bm25(chunks_fts, 3.0, 1.0, 1.0) AS score
				 FROM chunks_fts
				 JOIN chunks AS c ON c.rowid = chunks_fts.rowid
				 WHERE chunks_fts MATCH ?
				   AND (? = '' OR c.path = ? OR substr(c.path, 1, length(?) + 1) = ? || '/')
				 ORDER BY score DESC, c.path ASC, c.start_line ASC
				 LIMIT ?`,
			)
			.all(
				matchQuery,
				options.path ?? "",
				options.path ?? "",
				options.path ?? "",
				options.path ?? "",
				boundedLimit,
			) as unknown as SearchRow[];

		return rows.map((row) => ({
			matchTerms: [
				...new Set(
					[...String(row.matches).matchAll(/<mark>(.*?)<\/mark>/gu)].flatMap((match) => match[1].split(/\s+/u)),
				),
			],
			id: String(row.id),
			path: String(row.path),
			startLine: Number(row.startLine),
			endLine: Number(row.endLine),
			content: String(row.content),
			score: Math.max(0, Number(row.score)),
		}));
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.db.close();
	}

	private assertOpen(): void {
		if (this.closed) throw new Error("Code index is already closed");
	}
}
