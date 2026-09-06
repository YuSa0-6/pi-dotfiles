export interface CodeChunk {
	id: string;
	path: string;
	startLine: number;
	endLine: number;
	content: string;
}

export interface SearchResult {
	path: string;
	startLine: number;
	endLine: number;
	score: number;
	snippet: string;
	shortened?: boolean;
}

export interface RepositoryFile {
	path: string;
	absolutePath: string;
	content: string;
}

export interface ScanResult {
	files: RepositoryFile[];
	skippedFiles: string[];
	usedGitFileList: boolean;
}

export interface BuildIndexResult {
	repoPath: string;
	dbPath: string;
	fileCount: number;
	chunkCount: number;
	skippedFiles: string[];
}
