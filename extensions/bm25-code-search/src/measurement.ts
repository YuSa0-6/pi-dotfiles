import { resolve } from "node:path";

type WireObject = Record<string, unknown>;
function object(value: unknown): WireObject {
	return value !== null && typeof value === "object" ? (value as WireObject) : {};
}
function textBlocks(value: unknown): string[] {
	return (Array.isArray(value) ? value : [])
		.map(object)
		.filter((block) => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text as string);
}

/** Boundary-checked JSON / Extension events. Only finalized assistant usage. */
export class RunMeasurement {
	inputTokens = 0;
	cacheReadTokens = 0;
	cacheWriteTokens = 0;
	outputTokens = 0;
	toolCalls: Record<string, number> = {};
	filesRead = new Set<string>();
	bashGrepCalls = 0;
	toolOutputBytes = 0;
	toolErrors = 0;
	runErrors = 0;
	compactions = 0;
	usageComplete = true;
	finalAnswer = "";
	finalStopReason = "";
	private calls = new Set<string>();
	private completedCalls = new Set<string>();
	private readPaths = new Map<string, string>();

	accept(raw: unknown, cwd: string): void {
		const event = object(raw);
		if (event.type === "compaction_end" || event.type === "session_compact") {
			this.compactions++;
			this.usageComplete = false; // separate model usage is outside this collector
		}
		if (event.type === "message_end") {
			const message = object(event.message);
			if (message.role === "toolResult" && message.usage) this.usageComplete = false;
			if (message.role !== "assistant") return;
			const usage = object(message.usage);
			const count = (key: string): number => {
				const value = usage[key];
				if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
				if (value !== undefined) {
					this.runErrors++;
					this.usageComplete = false;
				}
				return 0;
			};
			this.inputTokens += count("input");
			this.cacheReadTokens += count("cacheRead");
			this.cacheWriteTokens += count("cacheWrite");
			this.outputTokens += count("output");
			this.finalStopReason = typeof message.stopReason === "string" ? message.stopReason : "";
			if (["error", "aborted"].includes(this.finalStopReason)) this.runErrors++;
			if (["stop", "length"].includes(this.finalStopReason)) this.finalAnswer = textBlocks(message.content).join("\n");
		}
		const id = event.toolCallId;
		if (typeof id !== "string") return;
		if (event.type === "tool_execution_start" && typeof event.toolName === "string" && !this.calls.has(id)) {
			this.calls.add(id);
			this.toolCalls[event.toolName] = (this.toolCalls[event.toolName] ?? 0) + 1;
			const args = object(event.args);
			if (event.toolName === "read" && typeof args.path === "string")
				this.readPaths.set(id, resolve(cwd, args.path.replace(/^@/, "")));
			if (event.toolName === "bash" && typeof args.command === "string" && /\b(rg|grep)\b/.test(args.command))
				this.bashGrepCalls++;
		}
		if (event.type === "tool_execution_end" && this.calls.has(id) && !this.completedCalls.has(id)) {
			this.completedCalls.add(id);
			if (event.isError) this.toolErrors++;
			const path = this.readPaths.get(id);
			if (path && !event.isError) this.filesRead.add(path);
			this.readPaths.delete(id);
			for (const text of textBlocks(object(event.result).content)) this.toolOutputBytes += Buffer.byteLength(text);
		}
	}

	snapshot() {
		return {
			inputTokens: this.inputTokens,
			cacheReadTokens: this.cacheReadTokens,
			cacheWriteTokens: this.cacheWriteTokens,
			totalInputTokens: this.inputTokens + this.cacheReadTokens + this.cacheWriteTokens,
			outputTokens: this.outputTokens,
			toolCallCount: this.calls.size,
			toolCalls: { ...this.toolCalls },
			grepCalls: this.toolCalls.grep ?? 0,
			bashGrepCalls: this.bashGrepCalls,
			readCalls: this.toolCalls.read ?? 0,
			searchCodeCalls: this.toolCalls.search_code ?? 0,
			filesRead: [...this.filesRead].sort(),
			toolOutputBytes: this.toolOutputBytes,
			toolErrors: this.toolErrors,
			runErrors: this.runErrors,
			compactions: this.compactions,
			usageComplete: this.usageComplete,
			finalStopReason: this.finalStopReason,
			taskCompleted: null, // Only an external rubric/human can judge semantic success.
		};
	}
}
