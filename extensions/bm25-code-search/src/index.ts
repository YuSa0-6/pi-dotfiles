export type { RankedChunk, RebuildMetadata } from "./db/sqlite.ts";
export { resolveIndexPath, SQLiteCodeIndex } from "./db/sqlite.ts";
export { chunkContent } from "./search/chunker.ts";
export type { BuildIndexOptions, EnsureIndexResult, ScanOptions } from "./search/indexer.ts";
export { buildIndex, ensureIndex, scanRepository, scanRepositoryWithStats } from "./search/indexer.ts";
export type { SearchCodeOptions } from "./search/search.ts";
export { createSnippet, formatSearchResults, SearchIndexNotFoundError, searchCode } from "./search/search.ts";
export { buildFtsMatchQuery, normalizeText, tokenize } from "./search/tokenizer.ts";
export type { BuildIndexResult, CodeChunk, RepositoryFile, ScanResult, SearchResult } from "./search/types.ts";
