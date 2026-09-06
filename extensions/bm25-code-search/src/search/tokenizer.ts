/**
 * Tokenization deliberately stays lightweight for the PoC. FTS5 keeps the
 * original source in `content`; these extra tokens make identifiers searchable
 * by their constituent words as well.
 */

const WORD_PATTERN = /[\p{L}\p{N}]+(?:[_-][\p{L}\p{N}]+)*/gu;
const IDENTIFIER_PART_PATTERN = /[\p{Lu}]+(?=[\p{Lu}][\p{Ll}]|\d|$)|[\p{Lu}]?[\p{Ll}]+|[\p{N}]+/gu;
const JAPANESE_RUN_PATTERN = /[\u3040-\u30ff\u3400-\u9fff]+/gu;

function canonicalize(token: string): string {
	return token.toLowerCase();
}

function addToken(tokens: Set<string>, token: string): void {
	const normalized = canonicalize(token);
	if (normalized.length > 0) tokens.add(normalized);
}

function addJapaneseBigrams(tokens: Set<string>, value: string): void {
	const characters = Array.from(value);
	if (characters.length < 2) return;

	for (let index = 0; index < characters.length - 1; index += 1) {
		addToken(tokens, characters.slice(index, index + 2).join(""));
	}
}

/**
 * Tokenize natural language and source identifiers.
 *
 * Examples:
 *   getUserProfile -> getuserprofile, get, user, profile
 *   organization_id -> organization_id, organization, id
 *   AuthService -> authservice, auth, service
 */
export function tokenize(value: string): string[] {
	const tokens = new Set<string>();

	for (const match of value.matchAll(WORD_PATTERN)) {
		const raw = match[0];
		addToken(tokens, raw);

		for (const segment of raw.split(/[_-]+/u)) {
			if (!segment) continue;
			const parts = segment.match(IDENTIFIER_PART_PATTERN);
			if (parts && parts.length > 0) {
				for (const part of parts) addToken(tokens, part);
			} else {
				addToken(tokens, segment);
			}
		}

		for (const japaneseRun of raw.matchAll(JAPANESE_RUN_PATTERN)) {
			addJapaneseBigrams(tokens, japaneseRun[0]);
		}
	}

	return [...tokens];
}

export function normalizeText(value: string): string {
	// Deduplicate expansions per occurrence, NOT per chunk: BM25 needs term frequency.
	return [...value.matchAll(WORD_PATTERN)].flatMap((match) => tokenize(match[0])).join(" ");
}

const STOP_WORDS = new Set(
	"a an the is are was were be been being how what where when which who why does do did can could should would please find show explain implementation of for to in on at with and or by from this that it its".split(
		" ",
	),
);
const quote = (term: string): string => `"${term.replaceAll('"', '""')}"`;

/** Keep identifier parts together: getUserProfile must not match just `get`.
 * Ordinary query words remain OR alternatives; missing vocabulary must not
 * force false negatives. All FTS syntax is generated, never interpolated.
 */
export function buildFtsMatchQuery(value: string): string {
	const words = [...new Set([...value.matchAll(WORD_PATTERN)].map((match) => match[0]))];
	const useful = words.filter((word) => !STOP_WORDS.has(word.toLowerCase()));
	return (useful.length ? useful : words)
		.slice(0, 32)
		.map((word) => {
			const terms = tokenize(word);
			const whole = quote(terms[0]);
			const parts = terms.slice(1);
			if (!parts.length) return whole;
			// Japanese expansions are overlapping bigrams, not identifier components.
			const joiner = words.length > 1 || /[\u3040-\u30ff\u3400-\u9fff]/u.test(word) ? " OR " : " AND ";
			return `(${whole} OR (${parts.map(quote).join(joiner)}))`;
		})
		.join(" OR ");
}
