import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// Worker mode for a pi session driven by a conductor (Claude Code, Codex) from another pane.
// Inert unless pi is started with --worker.

type Check = { name: string; run: string; timeoutSec?: number };
type CheckResult = { name: string; ok: boolean; exitCode: number | null; timedOut: boolean; tail: string };
type Status = "done" | "blocked" | "gate_failed" | "over_budget" | "aborted";
type Report = {
	status: Status;
	model: string | undefined;
	summary: string;
	checksConfigured: boolean;
	checks: CheckResult[];
	fixRounds: number;
	changedFiles: string[];
	cost: { usd: number; estimated: boolean; tokens: number };
};

const TAIL_CHARS = 4000;
const DEFAULT_TIMEOUT_SEC = 600;

async function loadChecks(cwd: string): Promise<Check[] | undefined> {
	let raw: string;
	try {
		raw = await readFile(join(cwd, ".pi", "verify.json"), "utf8");
	} catch {
		return undefined;
	}
	const parsed = JSON.parse(raw) as { checks?: unknown };
	if (!Array.isArray(parsed.checks)) throw new Error(".pi/verify.json: `checks` must be an array");
	return parsed.checks.map((c, i) => {
		if (typeof c?.name !== "string" || typeof c?.run !== "string") {
			throw new Error(`.pi/verify.json: checks[${i}] needs string \`name\` and \`run\``);
		}
		return { name: c.name, run: c.run, timeoutSec: typeof c.timeoutSec === "number" ? c.timeoutSec : undefined };
	});
}

function runCheck(check: Check, cwd: string): Promise<CheckResult> {
	return new Promise((resolve) => {
		const child = spawn(check.run, { cwd, shell: true, stdio: ["ignore", "pipe", "pipe"] });
		let out = "";
		const collect = (chunk: Buffer) => {
			out = (out + chunk.toString()).slice(-TAIL_CHARS);
		};
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		let timedOut = false;
		const timer = setTimeout(
			() => {
				timedOut = true;
				child.kill("SIGKILL");
			},
			(check.timeoutSec ?? DEFAULT_TIMEOUT_SEC) * 1000,
		);
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ name: check.name, ok: code === 0 && !timedOut, exitCode: code, timedOut, tail: out });
		});
	});
}

function git(args: string[], cwd: string): Promise<string> {
	return new Promise((resolve) => {
		const child = spawn("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"] });
		let out = "";
		child.stdout.on("data", (chunk: Buffer) => {
			out += chunk.toString();
		});
		child.on("close", () => resolve(out));
		child.on("error", () => resolve(""));
	});
}

async function changedFiles(cwd: string): Promise<string[]> {
	const status = await git(["status", "--porcelain", "--untracked-files=all"], cwd);
	return status
		.split("\n")
		.filter(Boolean)
		.map((line) => line.slice(3))
		.filter((path) => !path.startsWith(".pi/"));
}

function textOf(message: { content?: unknown }): string {
	if (typeof message.content === "string") return message.content;
	if (!Array.isArray(message.content)) return "";
	return message.content
		.filter((b): b is { type: "text"; text: string } => b?.type === "text")
		.map((b) => b.text)
		.join("\n");
}

function gateMessage(failed: CheckResult, round: number, max: number): string {
	const why = failed.timedOut ? "timed out" : `exited with ${failed.exitCode}`;
	return [
		`Verification check \`${failed.name}\` ${why} (fix round ${round}/${max}).`,
		"Fix the cause in the code, then run the check yourself before finishing.",
		"If the failure is outside the task's scope, stop and reply starting with `BLOCKED:`.",
		"",
		"Output tail:",
		"```",
		failed.tail.trimEnd(),
		"```",
	].join("\n");
}

export default function worker(pi: ExtensionAPI) {
	pi.registerFlag("worker", { type: "boolean", description: "Run as a conductor-driven worker" });
	pi.registerFlag("worker-report", { type: "string", description: "Write the worker report JSON here" });
	pi.registerFlag("worker-budget", { type: "string", default: "1", description: "Estimated USD cap per run" });
	pi.registerFlag("worker-fixes", { type: "string", default: "3", description: "Max verification fix rounds" });

	const enabled = () => pi.getFlag("worker") === true;
	let rules: string | undefined;
	let model: string | undefined;
	let summary = "";
	let usd = 0;
	let tokens = 0;
	let overBudget = false;
	let fixRounds = 0;
	let checks: CheckResult[] = [];
	let checksConfigured = false;
	let gateFailed = false;

	pi.on("before_agent_start", async (event) => {
		if (!enabled()) return;
		rules ??= await readFile(new URL("./rules.md", import.meta.url), "utf8");
		return { systemPrompt: `${event.systemPrompt}\n\n${rules}` };
	});

	pi.on("message_end", (event, ctx) => {
		if (!enabled() || event.message.role !== "assistant") return;
		const message = event.message as { model?: string; usage?: { totalTokens: number; cost: { total: number } } };
		model = message.model ?? model;
		summary = textOf(event.message as { content?: unknown }) || summary;
		usd += message.usage?.cost.total ?? 0;
		tokens += message.usage?.totalTokens ?? 0;
		if (!overBudget && usd > Number(pi.getFlag("worker-budget"))) {
			overBudget = true;
			ctx.abort();
		}
	});

	pi.on("agent_before_settle", async (event, ctx: ExtensionContext) => {
		if (!enabled() || overBudget || summary.trimStart().startsWith("BLOCKED:")) return;
		const configured = await loadChecks(ctx.cwd);
		checksConfigured = configured !== undefined;
		if (!configured) return;
		checks = [];
		for (const check of configured) {
			const result = await runCheck(check, ctx.cwd);
			checks.push(result);
			if (!result.ok) break;
		}
		const failed = checks.find((c) => !c.ok);
		gateFailed = failed !== undefined;
		const max = Number(pi.getFlag("worker-fixes"));
		if (!failed || fixRounds >= max) return;
		fixRounds++;
		return {
			entries: [
				...event.entries,
				{
					type: "custom_message",
					customType: "worker-gate",
					content: gateMessage(failed, fixRounds, max),
					display: true,
				},
			],
			continue: true,
		};
	});

	pi.on("agent_settled", async (event, ctx) => {
		if (!enabled()) return;
		const status: Status = overBudget
			? "over_budget"
			: event.aborted
				? "aborted"
				: summary.trimStart().startsWith("BLOCKED:")
					? "blocked"
					: gateFailed
						? "gate_failed"
						: "done";
		const report: Report = {
			status,
			model,
			summary,
			checksConfigured,
			checks,
			fixRounds,
			changedFiles: await changedFiles(ctx.cwd),
			cost: { usd: Math.round(usd * 1e4) / 1e4, estimated: true, tokens },
		};
		const path = pi.getFlag("worker-report");
		if (typeof path === "string" && path) await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
		// Interactive shutdown calls process.exit(0); an exit listener can still override the code.
		if (status !== "done") process.once("exit", () => (process.exitCode = 1));
		ctx.shutdown();
	});
}
