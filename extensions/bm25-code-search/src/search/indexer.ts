import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { link, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { Effect } from "effect";
import { withCodeIndex } from "../db/resource.ts";
import { resolveIndexPath } from "../db/sqlite.ts";
import { attempt, attemptPromise, runPromise } from "../effects.ts";
import { chunkContent, DEFAULT_CHUNK_OVERLAP, DEFAULT_CHUNK_SIZE } from "./chunker.ts";
import type { BuildIndexResult, RepositoryFile, ScanResult } from "./types.ts";

const execFileAsync = promisify(execFile);

export const DEFAULT_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".md"] as const;
export const DEFAULT_EXCLUDED_DIRECTORIES = [
	".git",
	".pi",
	".bench",
	"node_modules",
	"dist",
	"build",
	".next",
	"coverage",
	"vendor",
] as const;
export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;

export interface ScanOptions {
	extensions?: readonly string[];
	excludedDirectories?: readonly string[];
	respectGitignore?: boolean;
	maxFileBytes?: number;
}

export interface BuildIndexOptions extends ScanOptions {
	dbPath?: string;
	chunkSize?: number;
	overlap?: number;
}

export type EnsureIndexResult = { created: false; dbPath: string } | { created: true; result: BuildIndexResult };

interface GitFileList {
	root: string;
	paths: string[];
}

function toPosix(value: string): string {
	return value.replaceAll("\\", "/");
}

function normalizeExtensions(extensions: readonly string[]): Set<string> {
	return new Set(
		extensions.map((extension) => (extension.startsWith(".") ? extension : `.${extension}`).toLowerCase()),
	);
}

function isSupportedPath(path: string, extensions: Set<string>): boolean {
	return extensions.has(extname(path).toLowerCase());
}

function isExcludedPath(path: string, excludedDirectories: Set<string>): boolean {
	return toPosix(path)
		.split("/")
		.some((part) => excludedDirectories.has(part));
}

async function listGitFiles(repoPath: string, respectGitignore: boolean): Promise<GitFileList | undefined> {
	try {
		// Git may canonicalize /var to /private/var on macOS. Compare canonical
		// paths so a temporary directory symlink does not look outside the repo.
		const canonicalRepoPath = await realpath(repoPath);
		const rootResult = await execFileAsync("git", ["-C", canonicalRepoPath, "rev-parse", "--show-toplevel"]);
		const root = await realpath(rootResult.stdout.trim());
		const targetRelativePath = toPosix(relative(root, canonicalRepoPath));
		const pathspec = targetRelativePath ? `:(literal)${targetRelativePath.replace(/\/$/u, "")}/` : ".";
		const args = ["-C", root, "ls-files", "--cached", "--others"];
		if (respectGitignore) args.push("--exclude-standard");
		args.push("--full-name", "-z", "--", pathspec);

		const result = await execFileAsync("git", args, { maxBuffer: 16 * 1024 * 1024 });
		return {
			root,
			paths: [...new Set(result.stdout.split("\0").filter(Boolean))],
		};
	} catch {
		// A repository does not have to be a Git checkout. The filesystem walker
		// below is the fallback for that case (or when git is unavailable).
		return undefined;
	}
}

interface IgnoreRule {
	negated: boolean;
	matcher: RegExp;
}

function globToRegExp(pattern: string): RegExp {
	const anchored = pattern.startsWith("/");
	const directoryOnly = pattern.endsWith("/");
	const cleanPattern = pattern.replace(/^\//u, "").replace(/\/$/u, "");
	const hasSlash = cleanPattern.includes("/");
	let source = "";

	for (let index = 0; index < cleanPattern.length; index += 1) {
		const character = cleanPattern[index];
		if (character === "*" && cleanPattern[index + 1] === "*") {
			index += 1;
			if (cleanPattern[index + 1] === "/") {
				index += 1;
				source += "(?:.*/)?";
			} else {
				source += ".*";
			}
		} else if (character === "*") {
			source += "[^/]*";
		} else if (character === "?") {
			source += "[^/]";
		} else {
			source += character.replace(/[.+^${}()|[\]\\]/gu, "\\$&");
		}
	}

	const prefix = anchored || hasSlash ? "^" : "(?:^|/)";
	const suffix = directoryOnly ? "(?:/.*)?$" : "$";
	return new RegExp(`${prefix}${source}${suffix}`, "u");
}

async function loadGitignoreMatcher(
	repoPath: string,
	enabled: boolean,
	filename = ".gitignore",
): Promise<((path: string) => boolean) | undefined> {
	if (!enabled) return undefined;

	try {
		const content = await readFile(resolve(repoPath, filename), "utf8");
		const rules: IgnoreRule[] = [];
		for (const rawLine of content.split(/\r?\n/u)) {
			const line = rawLine.trim();
			if (!line || line.startsWith("#")) continue;

			const negated = line.startsWith("!");
			const pattern = (negated ? line.slice(1) : line).trim();
			if (!pattern) continue;
			rules.push({ negated, matcher: globToRegExp(pattern) });
		}

		return (path: string): boolean => {
			let ignored = false;
			for (const rule of rules) {
				if (rule.matcher.test(path)) ignored = !rule.negated;
			}
			return ignored;
		};
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return undefined;
	}
}

function isOutside(path: string): boolean {
	return isAbsolute(path) || path === ".." || path.startsWith("../");
}

async function readRepositoryFile(
	absolutePath: string,
	path: string,
	repoPath: string,
	maxFileBytes: number,
): Promise<RepositoryFile | undefined> {
	try {
		const fileStat = await lstat(absolutePath);
		if (!fileStat.isFile() || fileStat.size > maxFileBytes) return undefined;
		// A tracked file can have a symlinked parent even when the leaf is regular.
		if (isOutside(toPosix(relative(repoPath, await realpath(absolutePath))))) return undefined;
		const content = await readFile(absolutePath, "utf8");
		// Skip binary files that happen to use one of the supported extensions.
		if (content.includes("\0")) return undefined;
		return { path, absolutePath, content };
	} catch {
		return undefined;
	}
}

async function scanUsingGit(
	gitFiles: GitFileList,
	repoPath: string,
	extensions: Set<string>,
	excludedDirectories: Set<string>,
	maxFileBytes: number,
	isIgnored: ((path: string) => boolean) | undefined,
): Promise<ScanResult> {
	const files: RepositoryFile[] = [];
	const skippedFiles: string[] = [];

	for (const path of gitFiles.paths.sort()) {
		const absolutePath = resolve(gitFiles.root, path);
		const normalizedPath = toPosix(relative(repoPath, absolutePath));
		if (
			isOutside(normalizedPath) ||
			!isSupportedPath(normalizedPath, extensions) ||
			isExcludedPath(normalizedPath, excludedDirectories) ||
			isIgnored?.(normalizedPath)
		)
			continue;
		const file = await readRepositoryFile(absolutePath, normalizedPath, repoPath, maxFileBytes);
		if (file) {
			files.push(file);
		} else {
			skippedFiles.push(normalizedPath);
		}
	}

	return { files, skippedFiles, usedGitFileList: true };
}

async function walkFilesystem(
	repoPath: string,
	currentPath: string,
	maxFileBytes: number,
	extensions: Set<string>,
	excludedDirectories: Set<string>,
	isIgnored: ((path: string) => boolean) | undefined,
	files: RepositoryFile[],
	skippedFiles: string[],
): Promise<void> {
	const entries = await readdir(currentPath, { withFileTypes: true });
	entries.sort((left, right) => left.name.localeCompare(right.name));

	for (const entry of entries) {
		const absolutePath = resolve(currentPath, entry.name);
		const relativePath = toPosix(relative(repoPath, absolutePath));

		if (entry.isDirectory()) {
			if (excludedDirectories.has(entry.name) || isIgnored?.(relativePath)) continue;
			await walkFilesystem(
				repoPath,
				absolutePath,
				maxFileBytes,
				extensions,
				excludedDirectories,
				isIgnored,
				files,
				skippedFiles,
			);
			continue;
		}

		if (!entry.isFile() || isIgnored?.(relativePath) || !isSupportedPath(relativePath, extensions)) continue;
		const file = await readRepositoryFile(absolutePath, relativePath, repoPath, maxFileBytes);
		if (file) {
			files.push(file);
		} else {
			skippedFiles.push(relativePath);
		}
	}
}

export async function scanRepositoryWithStats(repoPath: string, options: ScanOptions = {}): Promise<ScanResult> {
	const resolvedRepoPath = await realpath(repoPath);
	const repoStat = await stat(resolvedRepoPath);
	if (!repoStat.isDirectory()) throw new Error(`Repository path is not a directory: ${resolvedRepoPath}`);

	const extensions = normalizeExtensions(options.extensions ?? DEFAULT_EXTENSIONS);
	const excludedDirectories = new Set(options.excludedDirectories ?? DEFAULT_EXCLUDED_DIRECTORIES);
	const respectGitignore = options.respectGitignore ?? true;
	const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
	if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1)
		throw new Error("maxFileBytes must be a positive integer");
	const searchIgnore = await loadGitignoreMatcher(resolvedRepoPath, true, ".bm25ignore");
	const gitFiles = await listGitFiles(resolvedRepoPath, respectGitignore);

	if (gitFiles) {
		return scanUsingGit(gitFiles, resolvedRepoPath, extensions, excludedDirectories, maxFileBytes, searchIgnore);
	}

	const files: RepositoryFile[] = [];
	const skippedFiles: string[] = [];
	const gitIgnore = await loadGitignoreMatcher(resolvedRepoPath, respectGitignore);
	const isIgnored = (path: string): boolean => Boolean(gitIgnore?.(path) || searchIgnore?.(path));
	await walkFilesystem(
		resolvedRepoPath,
		resolvedRepoPath,
		maxFileBytes,
		extensions,
		excludedDirectories,
		isIgnored,
		files,
		skippedFiles,
	);
	return { files, skippedFiles, usedGitFileList: false };
}

export async function scanRepository(repoPath: string, options: ScanOptions = {}): Promise<RepositoryFile[]> {
	return (await scanRepositoryWithStats(repoPath, options)).files;
}

function buildIndexProgram(
	repoPath: string,
	options: BuildIndexOptions,
	onlyIfMissing: boolean,
): Effect.Effect<EnsureIndexResult, Error> {
	return Effect.gen(function* () {
		const resolvedRepoPath = resolve(repoPath);
		const dbPath = resolveIndexPath(resolvedRepoPath, options.dbPath);
		if (onlyIfMissing && existsSync(dbPath)) return { created: false, dbPath } as const;
		const scan = yield* attemptPromise(() => scanRepositoryWithStats(resolvedRepoPath, options));
		const chunks = yield* attempt(() =>
			scan.files.flatMap((file) =>
				chunkContent(file.path, file.content, {
					chunkSize: options.chunkSize ?? DEFAULT_CHUNK_SIZE,
					overlap: options.overlap ?? DEFAULT_CHUNK_OVERLAP,
				}),
			),
		);
		const result: BuildIndexResult = {
			repoPath: resolvedRepoPath,
			dbPath,
			fileCount: scan.files.length,
			chunkCount: chunks.length,
			skippedFiles: scan.skippedFiles,
		};
		const rebuild = (path: string, temporary: boolean) =>
			withCodeIndex(
				path,
				{
					journalMode: temporary ? "delete" : "wal",
				},
				(index) => index.rebuild(chunks, { repoPath: resolvedRepoPath, fileCount: scan.files.length }),
			);

		if (dbPath === ":memory:" || existsSync(dbPath)) {
			if (onlyIfMissing) return { created: false, dbPath } as const;
			yield* rebuild(dbPath, false);
			return { created: true, result } as const;
		}
		// Publish first-time indexes only after closing a complete DELETE-journal
		// DB. Hard-link is atomic and cannot overwrite a concurrent winner. Never
		// rename over a live WAL database during an existing-index rebuild.
		return yield* Effect.acquireUseRelease(
			attemptPromise(async () => {
				await mkdir(dirname(dbPath), { recursive: true });
				return mkdtemp(join(dirname(dbPath), ".bm25-build-"));
			}),
			(directory) =>
				Effect.gen(function* () {
					const staged = join(directory, "index.sqlite");
					yield* rebuild(staged, true);
					const published = yield* attemptPromise(async () => {
						try {
							await link(staged, dbPath);
							return true;
						} catch (error) {
							if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
							throw error;
						}
					});
					if (published) return { created: true, result } as const;
					if (onlyIfMissing) return { created: false, dbPath } as const;
					yield* rebuild(dbPath, false);
					return { created: true, result } as const;
				}),
			(directory) => Effect.promise(() => rm(directory, { recursive: true, force: true })),
		);
	});
}

export function buildIndexEffect(
	repoPath: string,
	options: BuildIndexOptions = {},
): Effect.Effect<BuildIndexResult, Error> {
	return buildIndexProgram(repoPath, options, false).pipe(
		Effect.flatMap((result) =>
			result.created ? Effect.succeed(result.result) : Effect.fail(new Error("Explicit rebuild unexpectedly skipped")),
		),
	);
}

export function buildIndex(repoPath: string, options: BuildIndexOptions = {}): Promise<BuildIndexResult> {
	return runPromise(buildIndexEffect(repoPath, options));
}

/**
 * Create the default index only when it is absent. This is intentionally not a
 * freshness check: the PoC does not do incremental indexing, so callers use
 * buildIndex() explicitly after source changes when they need a refresh.
 */
export async function ensureIndex(repoPath: string, options: BuildIndexOptions = {}): Promise<EnsureIndexResult> {
	const resolvedRepoPath = resolve(repoPath);
	const dbPath = resolveIndexPath(resolvedRepoPath, options.dbPath);
	if (existsSync(dbPath)) return { created: false, dbPath };

	return runPromise(buildIndexProgram(resolvedRepoPath, options, true));
}

export function isSupportedExtension(path: string, extensions: readonly string[] = DEFAULT_EXTENSIONS): boolean {
	return isSupportedPath(basename(path), normalizeExtensions(extensions));
}
