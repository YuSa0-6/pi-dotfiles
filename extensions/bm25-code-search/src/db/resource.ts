import { Effect } from "effect";
import { attempt } from "../effects.ts";
import { SQLiteCodeIndex } from "./sqlite.ts";

/** Synchronous work with a scoped DB; release also runs on typed failure. */
export function withCodeIndex<A>(
	path: string,
	options: ConstructorParameters<typeof SQLiteCodeIndex>[1],
	use: (index: SQLiteCodeIndex) => A,
): Effect.Effect<A, Error> {
	return Effect.acquireUseRelease(
		attempt(() => new SQLiteCodeIndex(path, options)),
		(index) => attempt(() => use(index)),
		(index) => Effect.sync(() => index.close()),
	);
}
