/**
 * Tests for supportedLevels() in effort.ts.
 *
 * Run with:  node --test effort.test.ts
 *
 * effort.ts imports pi only as types (erased at runtime), so plain object
 * fakes cover every branch.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { supportedLevels } from "./effort.ts";

describe("supportedLevels", () => {
	it("non-reasoning or missing model only allows off", () => {
		assert.deepEqual(supportedLevels(undefined), ["off"]);
		assert.deepEqual(supportedLevels({ reasoning: false }), ["off"]);
	});

	it("reasoning model without a map defaults through high", () => {
		assert.deepEqual(supportedLevels({ reasoning: true }), [
			"off",
			"minimal",
			"low",
			"medium",
			"high",
		]);
	});

	it("null entries drop levels, unmapped off..high stay", () => {
		// gpt-6-sol shape: off:"none", minimal:null
		assert.deepEqual(
			supportedLevels({
				reasoning: true,
				thinkingLevelMap: {
					off: "none",
					minimal: null,
					low: "low",
					medium: "medium",
					high: "high",
					xhigh: "xhigh",
					max: "max",
				},
			}),
			["off", "low", "medium", "high", "xhigh", "max"],
		);
	});

	it("grok shape: off and minimal null, max null", () => {
		assert.deepEqual(
			supportedLevels({
				reasoning: true,
				thinkingLevelMap: {
					off: null,
					minimal: null,
					low: "low",
					medium: "medium",
					high: "high",
					xhigh: "xhigh",
					max: null,
				},
			}),
			["low", "medium", "high", "xhigh"],
		);
	});

	it("deepseek shape: explicit off:null, minimal remapped", () => {
		assert.deepEqual(
			supportedLevels({
				reasoning: true,
				thinkingLevelMap: {
					off: null,
					minimal: "low",
					low: "low",
					medium: "high",
					high: "high",
					xhigh: "max",
					max: "max",
				},
			}),
			["minimal", "low", "medium", "high", "xhigh", "max"],
		);
	});
});
