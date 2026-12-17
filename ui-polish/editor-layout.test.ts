import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(process.env.PI_TEST_PI_ENTRY ?? import.meta.url);
const tuiModule = await import(pathToFileURL(require.resolve("@earendil-works/pi-tui")).href);
const TuiMainScreen = tuiModule.TuiMainScreen ?? tuiModule.TUI;
const { Container } = tuiModule;

const {
	autocompleteOverlayRow,
	installDockPin,
	liftAutocomplete,
	linesAfter,
	pinDockByTail,
	splitAutocompleteLines,
} = await import("./editor-layout.ts");

test("splits a menu that the editor appended under the box", () => {
	const lines = ["top", "input", "bottom", "file-a", "file-b"];
	assert.deepEqual(splitAutocompleteLines(lines, 2), {
		editor: ["top", "input", "bottom"],
		menu: ["file-a", "file-b"],
	});
	assert.deepEqual(splitAutocompleteLines(lines, 0).menu, []);
	assert.deepEqual(splitAutocompleteLines(lines, 5).menu, []);
});

test("places the menu on the rows directly above the editor", () => {
	assert.equal(autocompleteOverlayRow(40, 3, 2, 5), 30);
	assert.equal(autocompleteOverlayRow(8, 3, 2, 5), 0);
});

test("pads above the dock when the screen is short, and leaves a full screen alone", () => {
	assert.deepEqual(pinDockByTail(["chat", "edit", "foot"], 6, 2), ["chat", "", "", "", "edit", "foot"]);
	assert.deepEqual(pinDockByTail(["a", "b", "c", "d"], 3, 2), ["a", "b", "c", "d"]);
	assert.deepEqual(pinDockByTail(["a"], 5, 0), ["a"]);
	assert.deepEqual(pinDockByTail(["a"], 5, 4), ["a"]);
});

test("counts only the components after the editor", () => {
	const editor = { id: "editor" };
	const box = { children: [editor] };
	const footer = { render: () => ["one", "two"] };
	assert.equal(linesAfter([box, { render: () => ["gap"] }, footer], editor, 80), 3);
	assert.equal(linesAfter([footer, box], editor, 80), 0);
});

test("keeps the dock at the bottom from the first frame through autocomplete and resize", () => {
	installDockPin(TuiMainScreen);
	const terminal = { rows: 20, columns: 80, hideCursor() {} };
	const tui = new TuiMainScreen(terminal);
	tui.requestRender = () => {};
	const dock = new Container();
	tui.addChild({ render: () => ["chat"] });
	tui.addChild(dock);
	tui.addChild({ render: () => ["status", "footer"] });
	const editor = {
		tui,
		autocompleteState: null as string | null,
		renderedAutocompleteHeight: 1,
		render(width: number) {
			return liftAutocomplete(this, this.autocompleteState ? ["box", "menu"] : ["box"], width);
		},
	};
	dock.addChild(editor);
	const frame = () => {
		const lines = tui.render(terminal.columns);
		return tui.hasOverlayEntries ? tui.compositeOverlays(lines, terminal.columns, terminal.rows) : lines;
	};
	const initial = frame();
	assert.equal(initial.length, 20);
	assert.deepEqual(initial.slice(-3), ["box", "status", "footer"]);
	editor.autocompleteState = "slash";
	assert.match(frame()[16], /menu/);
	editor.autocompleteState = null;
	assert.deepEqual(frame(), initial);
	terminal.rows = 8;
	assert.deepEqual(frame(), ["chat", "", "", "", "", "box", "status", "footer"]);
	dock.clear();
	dock.addChild({ render: () => ["selector"] });
	assert.deepEqual(frame(), ["chat", "selector", "status", "footer"]);
});

test("lifts the menu into an overlay above the editor", () => {
	const shown: { row: number; width: number; nonCapturing: boolean }[] = [];
	const editor = {
		autocompleteState: "regular",
		renderedAutocompleteHeight: 2,
		tui: {
			terminal: { rows: 20, columns: 80 },
			children: [] as unknown[],
			showOverlay(component: { render: (width: number) => string[] }, options: { row: number; width: number; nonCapturing: boolean }) {
				shown.push({ row: options.row, width: options.width, nonCapturing: options.nonCapturing });
				assert.deepEqual(component.render(80), ["file-a", "file-b"]);
				return { hide() {} };
			},
		},
	};
	editor.tui.children = [editor, { render: () => ["foot"] }];
	const placed = liftAutocomplete(editor, ["box", "file-a", "file-b"], 40);
	assert.deepEqual(placed, ["box"]);
	assert.deepEqual(shown, [{ row: 16, width: 80, nonCapturing: true }]);
});

test("keeps the menu inline in pir sessions with narrow remote clients", () => {
	const previous = process.env.PI_WORKSPACE_HOST;
	process.env.PI_WORKSPACE_HOST = "remote-host";
	try {
		let overlays = 0;
		const editor = {
			autocompleteState: "slash",
			renderedAutocompleteHeight: 2,
			tui: {
				terminal: { rows: 45, columns: 49 },
				children: [] as unknown[],
				showOverlay() {
					overlays++;
					return { hide() {} };
				},
			},
		};
		assert.deepEqual(liftAutocomplete(editor, ["box", "slash-a", "slash-b"], 49), ["box", "slash-a", "slash-b"]);
		editor.renderedAutocompleteHeight = 1;
		assert.deepEqual(liftAutocomplete(editor, ["box", "slash-new"], 49), ["box", "slash-new"]);
		assert.equal(overlays, 0);
	} finally {
		if (previous === undefined) delete process.env.PI_WORKSPACE_HOST;
		else process.env.PI_WORKSPACE_HOST = previous;
	}
});

for (const transition of ["clear input", "selector", "reload", "replace editor"]) {
	test(`removes autocomplete when transitioning to ${transition}`, () => {
		const tui = new TuiMainScreen({ rows: 20, columns: 80, hideCursor() {} });
		tui.requestRender = () => {};
		const dock = new Container();
		tui.addChild(dock);
		tui.addChild({ render: () => ["footer"] });
		const editor = {
			autocompleteState: "slash" as string | null,
			renderedAutocompleteHeight: 1,
			tui,
			render(width: number): string[] {
				return liftAutocomplete(this, this.autocompleteState ? ["box", "OLD-COMPLETION"] : ["box"], width);
			},
		};
		dock.addChild(editor);
		const frame = () => {
			const lines = tui.render(80);
			return tui.hasOverlayEntries ? tui.compositeOverlays(lines, 80, 20) : lines;
		};
		const hasOldMenu = () => frame().some((line: string) => line.includes("OLD-COMPLETION"));
		assert.equal(hasOldMenu(), true);
		if (transition === "clear input") {
			editor.autocompleteState = null;
		} else {
			dock.clear();
			dock.addChild({ render: () => [transition] });
		}
		tui.overlayStack.at(-1).component.invalidate();
		if (transition !== "clear input") {
			editor.autocompleteState = null;
			dock.clear();
			dock.addChild(editor);
			assert.equal(hasOldMenu(), false);
			editor.autocompleteState = "slash";
			assert.equal(hasOldMenu(), true);
		}
	});
}
