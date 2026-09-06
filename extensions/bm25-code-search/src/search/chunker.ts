import type { CodeChunk } from "./types.ts";

export interface ChunkOptions {
	chunkSize?: number;
	overlap?: number;
}

export const DEFAULT_CHUNK_SIZE = 80;
export const DEFAULT_CHUNK_OVERLAP = 20;

function splitLines(content: string): string[] {
	const normalized = content.replace(/\r\n?/gu, "\n");
	if (normalized.length === 0) return [];

	const lines = normalized.split("\n");
	if (lines.at(-1) === "") lines.pop();
	return lines;
}

function validateOptions(chunkSize: number, overlap: number): void {
	if (!Number.isInteger(chunkSize) || chunkSize < 1) {
		throw new Error(`chunkSize must be a positive integer (received ${chunkSize})`);
	}
	if (!Number.isInteger(overlap) || overlap < 0 || overlap >= chunkSize) {
		throw new Error(`overlap must be an integer from 0 to chunkSize - 1 (received ${overlap})`);
	}
}

export function chunkContent(path: string, content: string, options: ChunkOptions = {}): CodeChunk[] {
	const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
	const overlap = options.overlap ?? DEFAULT_CHUNK_OVERLAP;
	validateOptions(chunkSize, overlap);

	const lines = splitLines(content);
	const step = chunkSize - overlap;
	const chunks: CodeChunk[] = [];

	for (let start = 0; start < lines.length; start += step) {
		const end = Math.min(start + chunkSize, lines.length);
		const chunkContent = lines.slice(start, end).join("\n");

		// Whitespace-only windows do not help search and only add duplicate noise.
		if (chunkContent.trim().length > 0) {
			const startLine = start + 1;
			const endLine = end;
			chunks.push({
				id: `${path}:${startLine}-${endLine}`,
				path,
				startLine,
				endLine,
				content: chunkContent,
			});
		}

		if (end === lines.length) break;
	}

	return chunks;
}
