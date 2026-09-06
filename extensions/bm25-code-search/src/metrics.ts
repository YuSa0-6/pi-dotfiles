import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { RunMeasurement } from "./measurement.ts";

/** Optional local observations; semantic completion must be graded separately. */
export function registerMetrics(pi: ExtensionAPI): void {
	let task: { startedAt: string; measurement: RunMeasurement } | undefined;
	async function flush(ctx: ExtensionContext, settled: boolean): Promise<void> {
		if (!task) return;
		const current = task;
		task = undefined;
		const record = {
			timestamp: new Date().toISOString(),
			startedAt: current.startedAt,
			sessionId: ctx.sessionManager.getSessionId(),
			provider: ctx.model?.provider,
			model: ctx.model?.id,
			thinking: ctx.thinkingLevel,
			...current.measurement.snapshot(),
			settled,
		};
		try {
			await mkdir(join(ctx.cwd, ".pi"), { recursive: true });
			await appendFile(join(ctx.cwd, ".pi/bm25-code-search-metrics.jsonl"), `${JSON.stringify(record)}\n`);
		} catch (error) {
			if (ctx.hasUI) ctx.ui.notify(`Could not write BM25 metrics: ${String(error)}`, "warning");
		}
	}
	pi.on("before_agent_start", async (_event, ctx) => {
		await flush(ctx, false);
		task = { startedAt: new Date().toISOString(), measurement: new RunMeasurement() };
	});
	pi.on("message_end", (event, ctx) => {
		task?.measurement.accept(event, ctx.cwd);
	});
	pi.on("tool_execution_start", (event, ctx) => {
		task?.measurement.accept(event, ctx.cwd);
	});
	pi.on("tool_execution_end", (event, ctx) => {
		task?.measurement.accept(event, ctx.cwd);
	});
	pi.on("session_compact", (event, ctx) => {
		task?.measurement.accept(event, ctx.cwd);
	});
	pi.on("agent_settled", async (_event, ctx) => {
		await flush(ctx, true);
	});
	pi.on("session_shutdown", async (_event, ctx) => {
		await flush(ctx, false);
	});
}
