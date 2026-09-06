import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { registerMetrics } from "./metrics.ts";
import { ensureIndex } from "./search/indexer.ts";
import { formatSearchResults, searchCode } from "./search/search.ts";

export default function (pi: ExtensionAPI): void {
	pi.on("session_start", async (_event, ctx) => {
		try {
			const index = await ensureIndex(ctx.cwd);
			if (index.created && ctx.hasUI) {
				ctx.ui.notify(
					`BM25 index was missing and was created (${index.result.fileCount} files, ${index.result.chunkCount} chunks).`,
					"info",
				);
			}
		} catch (error) {
			if (ctx.hasUI) {
				ctx.ui.notify(
					`Could not create the missing BM25 index: ${error instanceof Error ? error.message : String(error)}`,
					"warning",
				);
			}
		}
	});

	pi.registerTool({
		name: "search_code",
		label: "Search Code",
		description:
			"BM25 code search. Up to 5 ranked excerpts, adaptive 1–16 lines, 4KB total. Locations refer to displayed indexed lines, which may be stale. Not semantic search.",
		promptSnippet: "Locate implementation with BM25 keywords",
		promptGuidelines: [
			"Use search_code with distinctive code identifiers before broad exploration; use read/grep directly for known locations or exact strings. Optional path restricts a file/directory.",
			"After search_code, read only missing implementation context, then answer. Do not inspect tests/docs/callers or grep just for line numbers unless requested or needed to resolve uncertainty. Always read current source before editing.",
		],
		parameters: Type.Object({
			query: Type.String({
				minLength: 1,
				maxLength: 500,
				description: "Code identifiers or keywords in the source language",
			}),
			limit: Type.Optional(
				Type.Integer({
					minimum: 1,
					maximum: 5,
					description: "Maximum results (default 5)",
				}),
			),
			path: Type.Optional(
				Type.String({ maxLength: 500, description: "Literal repo-relative file/directory; no glob" }),
			),
		}),
		execute: async (_toolCallId, params, signal, _onUpdate, ctx) => {
			signal?.throwIfAborted();
			const results = searchCode({
				repoPath: ctx.cwd,
				query: params.query,
				limit: params.limit,
				path: params.path,
			});

			return {
				content: [{ type: "text", text: formatSearchResults(params.query, results) }],
				details: {
					query: params.query,
					results,
				},
			};
		},
	});

	registerMetrics(pi);
}
