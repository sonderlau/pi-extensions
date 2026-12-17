import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	classifyTasks,
	createSettleState,
	decideFinal,
	escalateIgnoredClassifications,
	markNoticeSeen,
	noteClassificationPrompt,
	taskRef,
	upsertTask,
} from "./state.ts";

describe("background-settle state", () => {
	it("asks for classification before waiting on unknown work", () => {
		const state = createSettleState();
		upsertTask(state, { kind: "bg", id: "build", status: "running" });

		const decision = decideFinal(state);
		assert.equal(decision.action, "classify");
		assert.deepEqual(decision.unclassified.map((task) => task.id), ["build"]);
	});

	it("waits for important work but ignores detached persistent work", () => {
		const state = createSettleState();
		const server = upsertTask(state, { kind: "bg", id: "server", status: "running" });
		const test = upsertTask(state, { kind: "bg", id: "test", status: "running" });
		classifyTasks(state, [testRef(test)], [taskRef("bg", server.id)]);

		assert.equal(decideFinal(state).action, "wait");
		assert.deepEqual(decideFinal(state).waiting.map((task) => task.id), ["test"]);

		upsertTask(state, { kind: "bg", id: "test", status: "done" });
		assert.equal(decideFinal(state).action, "wait", "completion notice must reach the model first");

		markNoticeSeen(state, taskRef("bg", "test"));
		assert.equal(decideFinal(state).action, "allow");
	});

	it("does not create a pending notice for detached work", () => {
		const state = createSettleState();
		const task = upsertTask(state, { kind: "bg", id: "server", status: "running" });
		classifyTasks(state, [], [task.ref]);
		upsertTask(state, { kind: "bg", id: "server", status: "done" });

		assert.equal(task.terminalNoticePending, false);
		assert.equal(decideFinal(state).action, "allow");
	});

	it("escalates repeatedly ignored classification instead of looping forever", () => {
		const state = createSettleState();
		const task = upsertTask(state, { kind: "bg", id: "mystery", status: "running" });
		noteClassificationPrompt(state, task);
		assert.equal(decideFinal(state).action, "classify");
		noteClassificationPrompt(state, task);

		assert.deepEqual(escalateIgnoredClassifications(state).map((item) => item.id), ["mystery"]);
		assert.equal(decideFinal(state).action, "wait");
	});

	it("reports unknown classification refs without corrupting known tasks", () => {
		const state = createSettleState();
		const task = upsertTask(state, { kind: "bg", id: "known", status: "running" });
		const result = classifyTasks(state, [task.ref], ["bg:missing"]);

		assert.equal(task.classification, "important");
		assert.deepEqual(result.unknown, ["bg:missing"]);
	});
});

function testRef(task: { ref: string }): string {
	return task.ref;
}
