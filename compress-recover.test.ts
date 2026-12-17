/**
 * Tests for compress-recover.ts.
 *
 * Run with:  node --test compress-recover.test.ts
 *
 * The extension imports pi only as types, so a hand-made `pi` that records
 * handlers is enough to drive it.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import compressRecover, { isUnexecutedCompress, MAX_RETRIES, RETRY_PROMPT } from "./compress-recover.ts";

const assistant = (content: unknown[], stopReason = "stop") => ({ role: "assistant", stopReason, content });
const text = (t: string) => ({ type: "text", text: t });

// The two shapes seen in the failing glm-5.4 session (unquoted and quoted key).
const UNQUOTED = '<compress>{ content: "m00002–m00050 audit\\nGOAL: ..." }</compress>';
const QUOTED = '\n<compress>{\n"content": "m00122–m00137 audit"\n}';

describe("isUnexecutedCompress", () => {
	it("matches both observed text-form shapes", () => {
		assert.equal(isUnexecutedCompress(assistant([text(UNQUOTED)])), true);
		assert.equal(isUnexecutedCompress(assistant([text(QUOTED)])), true);
	});

	it("matches billion-context's own <acp_compress> tag", () => {
		assert.equal(isUnexecutedCompress(assistant([text('<acp_compress>{"content":"x"}</acp_compress>')])), true);
	});

	it("ignores prose that only mentions the tag", () => {
		assert.equal(isUnexecutedCompress(assistant([text("The model wrote <compress> as text.")])), false);
		assert.equal(isUnexecutedCompress(assistant([text("use `<compress>{}` here")])), false);
	});

	it("ignores a real tool call, even if text also contains the tag", () => {
		const message = assistant([text(UNQUOTED), { type: "toolCall", name: "compress", arguments: {} }], "toolUse");
		assert.equal(isUnexecutedCompress(message), false);
		assert.equal(isUnexecutedCompress(assistant([text(UNQUOTED), { type: "toolCall", name: "bash" }])), false);
	});

	it("ignores non-stop and non-assistant messages", () => {
		assert.equal(isUnexecutedCompress(assistant([text(UNQUOTED)], "length")), false);
		assert.equal(isUnexecutedCompress({ role: "user", content: [text(UNQUOTED)] }), false);
		assert.equal(isUnexecutedCompress(undefined), false);
	});
});

function load() {
	const handlers = new Map<string, (event: any, ctx: any) => any>();
	compressRecover({ on: (name: string, fn: any) => handlers.set(name, fn) } as any);
	const notices: Array<[string, string]> = [];
	const ctx = { hasUI: true, ui: { notify: (msg: string, level: string) => notices.push([level, msg]) } };
	const turnEnd = (message: unknown, entries: unknown[] = []) => handlers.get("turn_end")!({ message, entries }, ctx);
	return { handlers, notices, turnEnd };
}

describe("turn_end handler", () => {
	it("continues the run with one hidden custom message and keeps existing entries", () => {
		const { turnEnd, notices } = load();
		const existing = { type: "custom", customType: "other" };
		const result = turnEnd(assistant([text(UNQUOTED)]), [existing]);
		assert.deepEqual(result, {
			entries: [
				existing,
				{ type: "custom_message", customType: "compress-recover:retry", display: false, content: RETRY_PROMPT },
			],
			continue: true,
		});
		assert.deepEqual(notices, [["warning", `compress 被写成了文本、未执行，自动要求重试（1/${MAX_RETRIES}）`]]);
	});

	it("does nothing for an ordinary final answer", () => {
		const { turnEnd, notices } = load();
		assert.equal(turnEnd(assistant([text("done")])), undefined);
		assert.deepEqual(notices, []);
	});

	it("gives up after MAX_RETRIES consecutive failures, then starts fresh", () => {
		const { turnEnd, notices } = load();
		const failed = assistant([text(QUOTED)]);
		for (let i = 0; i < MAX_RETRIES; i++) assert.equal(turnEnd(failed).continue, true);
		assert.equal(turnEnd(failed), undefined);
		assert.deepEqual(notices.at(-1), ["error", `compress 连续 ${MAX_RETRIES} 次被模型写成文本，已停止自动重试`]);
		assert.equal(turnEnd(failed).continue, true);
	});

	it("a successful compress tool call resets the retry budget", () => {
		const { turnEnd } = load();
		const failed = assistant([text(QUOTED)]);
		for (let i = 0; i < MAX_RETRIES; i++) turnEnd(failed);
		turnEnd(assistant([{ type: "toolCall", name: "compress", arguments: {} }], "toolUse"));
		assert.equal(turnEnd(failed).continue, true);
	});

	it("session_start resets the retry budget", () => {
		const { turnEnd, handlers } = load();
		const failed = assistant([text(QUOTED)]);
		for (let i = 0; i < MAX_RETRIES; i++) turnEnd(failed);
		handlers.get("session_start")!({}, {});
		assert.equal(turnEnd(failed).continue, true);
	});

	it("stays quiet without a UI", () => {
		const handlers = new Map<string, (event: any, ctx: any) => any>();
		compressRecover({ on: (name: string, fn: any) => handlers.set(name, fn) } as any);
		const ctx = { hasUI: false, ui: { notify: () => assert.fail("notify without UI") } };
		const result = handlers.get("turn_end")!({ message: assistant([text(UNQUOTED)]) }, ctx);
		assert.equal(result.continue, true);
	});
});
