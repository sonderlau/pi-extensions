/**
 * 自由输入必须在组件 focused 时让 Editor 发出 CURSOR_MARKER。
 * 否则硬件光标停在满宽底边行尾，输入法锚到屏幕右边。
 *
 * Run with:  node --test ask-user-question/view-focus.test.ts
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { CURSOR_MARKER } from "@earendil-works/pi-tui";
import { createQuestionnaireView } from "./view.ts";

const theme = {
	fg: (_name: string, text: string) => text,
	bg: (_name: string, text: string) => text,
	bold: (text: string) => text,
};

function openCustomInput() {
	const view = createQuestionnaireView(
		{ requestRender() {}, terminal: { rows: 24 } } as never,
		theme as never,
		{
			questions: [
				{
					question: "Pick",
					header: "Pick",
					options: [
						{ label: "A", description: "a" },
						{ label: "B", description: "b" },
					],
				},
			],
		},
		() => {},
	);
	view.handleInput?.("3");
	return view as typeof view & { focused: boolean; invalidate: () => void };
}

test("focused custom input emits the hardware cursor marker", () => {
	const view = openCustomInput();
	view.focused = true;
	view.invalidate();
	const lines = view.render(40).join("\n");
	assert.equal(lines.includes(CURSOR_MARKER), true);
});

test("unfocused custom input does not emit the marker", () => {
	const view = openCustomInput();
	view.focused = false;
	view.invalidate();
	const lines = view.render(40).join("\n");
	assert.equal(lines.includes(CURSOR_MARKER), false);
});
