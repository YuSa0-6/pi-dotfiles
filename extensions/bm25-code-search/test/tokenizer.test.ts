import assert from "node:assert/strict";
import test from "node:test";

import { buildFtsMatchQuery, normalizeText, tokenize } from "../src/search/tokenizer.ts";

test("tokenizer expands common source identifiers", () => {
	const tokens = tokenize("getUserProfile organization_id get-user-profile AuthService organizationId");

	for (const expected of [
		"getuserprofile",
		"get",
		"user",
		"profile",
		"organization_id",
		"organization",
		"id",
		"authservice",
		"auth",
		"service",
		"organizationid",
	]) {
		assert.ok(tokens.includes(expected), `expected token ${expected}`);
	}
});

test("tokenizer adds Japanese bigrams and keeps normalized text searchable", () => {
	const normalized = normalizeText("有効期限 AuthService");
	assert.match(normalized, /有効/);
	assert.match(normalized, /効期/);
	assert.match(normalized, /期限/);
	assert.match(normalized, /authservice/);
	assert.match(normalized, /auth/);
	assert.match(normalized, /service/);
});

test("FTS query quotes terms instead of accepting FTS operators", () => {
	const query = buildFtsMatchQuery('organization OR role "admin"');
	assert.equal(query, '"organization" OR "role" OR "admin"');
});
