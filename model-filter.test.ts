import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";

import modelFilter from "./model-filter.ts";

describe("modelFilter", () => {
	it("keeps built-in metadata while removing only the retired models", () => {
		const registrations = new Map<string, { models?: Array<{ id: string }> }>();
		modelFilter({
			registerProvider(provider: string, config: { models?: Array<{ id: string }> }) {
				registrations.set(provider, config);
			},
		} as unknown as ExtensionAPI);

		const xai = registrations.get("xai")?.models ?? [];
		assert.deepEqual(xai.map((model) => model.id), getBuiltinModels("xai")
			.filter((model) => model.id !== "grok-4.3" && model.id !== "grok-4.5")
			.map((model) => model.id));
		assert.ok(xai.some((model) => model.id === "grok-4.6"));
		assert.ok(xai.some((model) => model.id === "grok-4.7"));

		const zai = registrations.get("zai-coding-cn")?.models ?? [];
		assert.deepEqual(zai.map((model) => model.id), getBuiltinModels("zai-coding-cn")
			.filter((model) => model.id !== "glm-5.3" && model.id !== "glm-5.3-flash")
			.map((model) => model.id));
		assert.ok(zai.some((model) => model.id === "glm-5.4"));
	});
});
