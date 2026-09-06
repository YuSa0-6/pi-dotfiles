import { Effect, Either } from "effect";

const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));
export const attempt = <A>(evaluate: () => A): Effect.Effect<A, Error> => Effect.try({ try: evaluate, catch: asError });
export const attemptPromise = <A>(evaluate: () => Promise<A>): Effect.Effect<A, Error> =>
	Effect.tryPromise({ try: evaluate, catch: asError });

// Keep the public sync/Promise APIs and original Error subclasses. Effect's
// default runners wrap failures in FiberFailure, which would break callers'
// instanceof checks and obscure actionable CLI errors.
export function runSync<A>(effect: Effect.Effect<A, Error>): A {
	const result = Effect.runSync(Effect.either(effect));
	if (Either.isLeft(result)) throw result.left;
	return result.right;
}
export async function runPromise<A>(effect: Effect.Effect<A, Error>): Promise<A> {
	const result = await Effect.runPromise(Effect.either(effect));
	if (Either.isLeft(result)) throw result.left;
	return result.right;
}
