/**
 * Two layout fixes for the regular (non-fullscreen) TUI:
 *
 * 1. `@` / slash autocomplete is appended under the input, so it pushes the
 *    footer down. Lift those rows into a non-capturing overlay parked just
 *    above the editor. Keys still go to the editor, which already owns the menu.
 *    Pir keeps the menu inline: remote clients may reflow the stream at a
 *    different width, which would detach an absolutely positioned overlay.
 * 2. pi-tui pads a short screen with blank rows after the last component, so
 *    the footer sits in the middle with a gap under it. Move that pad to just
 *    above the editor. The footer then occupies the last rows.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const RENDER_MARK = Symbol.for("sonderlau.editor-layout.render");
const PIN_MARK = Symbol.for("sonderlau.editor-layout.pin");
const TAIL = Symbol.for("sonderlau.editor-layout.tail");
const MENU = Symbol.for("sonderlau.editor-layout.menu");
const BUSY = Symbol.for("sonderlau.editor-layout.busy");

type LineComponent = { render: (width: number) => string[]; invalidate: () => void };

export function splitAutocompleteLines(
	lines: readonly string[],
	menuHeight: number,
): { editor: string[]; menu: string[] } {
	if (menuHeight <= 0 || menuHeight >= lines.length) return { editor: [...lines], menu: [] };
	return {
		editor: lines.slice(0, lines.length - menuHeight),
		menu: lines.slice(lines.length - menuHeight),
	};
}

/** Screen row of a menu that sits on top of the rows just above the editor. */
export function autocompleteOverlayRow(
	termRows: number,
	editorLines: number,
	belowLines: number,
	menuLines: number,
): number {
	return Math.max(0, termRows - belowLines - editorLines - menuLines);
}

/**
 * When the buffer is shorter than the terminal, insert blank rows so the last
 * `tailLines` (editor + widgets under it + footer) sit on the bottom.
 */
export function pinDockByTail(lines: readonly string[], height: number, tailLines: number): string[] {
	if (tailLines <= 0 || tailLines > lines.length || lines.length >= height) return [...lines];
	const pad = height - lines.length;
	const splitAt = lines.length - tailLines;
	return [...lines.slice(0, splitAt), ...Array.from({ length: pad }, () => ""), ...lines.slice(splitAt)];
}

function componentContains(node: unknown, target: unknown, seen = new Set<unknown>()): boolean {
	if (node === target) return true;
	if (node === null || typeof node !== "object" || seen.has(node)) return false;
	seen.add(node);
	const children = (node as { children?: unknown }).children;
	if (!Array.isArray(children)) return false;
	return children.some((child) => componentContains(child, target, seen));
}

/** How many rows the components after `target` contribute. */
export function linesAfter(children: readonly unknown[], target: unknown, width: number): number {
	const index = children.findIndex((child) => componentContains(child, target));
	if (index < 0) return 0;
	let count = 0;
	for (const child of children.slice(index + 1)) {
		const render = (child as { render?: (width: number) => unknown }).render;
		if (typeof render !== "function") continue;
		const lines = render.call(child, width);
		if (Array.isArray(lines)) count += lines.length;
	}
	return count;
}

type MenuState = {
	lines: string[];
	options: { row: number; col: number; width: number; nonCapturing: boolean; visible: () => boolean };
	handle?: { hide: () => void };
};

type EditorLike = {
	tui?: {
		terminal?: { rows?: number; columns?: number };
		children?: unknown[];
		showOverlay?: (component: LineComponent, options: MenuState["options"]) => { hide: () => void };
		[TAIL]?: number;
	};
	autocompleteState: unknown;
	renderedAutocompleteHeight: number;
	[MENU]?: MenuState;
	[BUSY]?: boolean;
};

function hideMenu(editor: EditorLike): void {
	const menu = editor[MENU];
	if (!menu) return;
	menu.handle?.hide();
	menu.handle = undefined;
	menu.lines = [];
}

type ScreenRender = ((width: number) => string[]) & { [PIN_MARK]?: boolean };

export function installDockPin(MainScreen: { prototype: { render: ScreenRender } } | undefined): void {
	const proto = MainScreen?.prototype;
	if (!proto || typeof proto.render !== "function" || proto.render[PIN_MARK]) return;
	const original = proto.render;
	// Regular mode skips overlay composition entirely when there is no menu.
	const wrapped: ScreenRender = function (this: NonNullable<EditorLike["tui"]>, width) {
		// A selector can replace the editor for a frame.
		this[TAIL] = 0;
		const lines = original.call(this, width);
		const height = this.terminal?.rows ?? 0;
		return this[TAIL] && lines.length < height ? pinDockByTail(lines, height, this[TAIL]) : lines;
	};
	wrapped[PIN_MARK] = true;
	proto.render = wrapped;
}

export function liftAutocomplete(editor: EditorLike, lines: readonly string[], width: number): string[] {
	const menuHeight = editor.autocompleteState ? editor.renderedAutocompleteHeight : 0;
	const split = splitAutocompleteLines(lines, menuHeight);
	// A sibling render (the footer, while we measure it) can re-enter the editor.
	// Strip the menu and skip the measure so the two renders can't recurse.
	if (editor[BUSY]) return split.editor;
	editor[BUSY] = true;
	let below = 0;
	try {
		below = linesAfter(editor.tui?.children ?? [], editor, width);
	} finally {
		editor[BUSY] = false;
	}
	const tui = editor.tui;
	// Remote clients can reflow the stream at a different width; absolute overlay
	// rows would detach from the menu and leave stale text on narrow screens.
	const overlayReady = !process.env.PI_WORKSPACE_HOST && split.menu.length > 0 && tui && typeof tui.showOverlay === "function" && (tui.terminal?.rows ?? 0) > 0;
	const placed = overlayReady ? split.editor : [...lines];
	if (tui) tui[TAIL] = placed.length + below;
	if (!overlayReady || !tui) {
		hideMenu(editor);
		return placed;
	}
	const termRows = tui.terminal?.rows ?? 0;
	const termCols = tui.terminal?.columns ?? width;
	const row = autocompleteOverlayRow(termRows, split.editor.length, below, split.menu.length);
	let menu = editor[MENU];
	if (!menu) {
		menu = {
			lines: split.menu,
			options: {
				row, col: 0, width: termCols, nonCapturing: true,
				// Selectors replace the editor, so its render-based cleanup cannot run.
				visible: () => Boolean(editor.autocompleteState) && menu!.lines.length > 0 && componentContains(tui, editor),
			},
		};
		const component: LineComponent = { render: () => menu!.lines, invalidate() {} };
		menu.handle = tui.showOverlay(component, menu.options);
		editor[MENU] = menu;
	} else {
		menu.lines = split.menu;
		menu.options.row = row;
		menu.options.width = termCols;
		if (!menu.handle) menu.handle = tui.showOverlay({ render: () => menu!.lines, invalidate() {} }, menu.options);
	}
	return split.editor;
}

type EditorCtor = { prototype: { render: (width: number) => string[] } & { [RENDER_MARK]?: boolean } };

export function installEditorLayout(Editor: EditorCtor | undefined): void {
	const proto = Editor?.prototype;
	if (!proto || typeof proto.render !== "function" || proto.render[RENDER_MARK]) return;
	const original = proto.render;
	const wrapped = function (this: EditorLike, width: number) {
		return liftAutocomplete(this, original.call(this, width), width);
	};
	(wrapped as { [RENDER_MARK]?: boolean })[RENDER_MARK] = true;
	proto.render = wrapped;
}

export default function editorLayout(pi: ExtensionAPI) {
	const install = () => {
		void import("@earendil-works/pi-tui")
			.then((mod) => {
				installDockPin(mod.TuiMainScreen);
				installEditorLayout((mod as { Editor?: EditorCtor }).Editor);
			})
			.catch(() => {
				// no editor to patch
			});
	};
	install();
	pi.on("session_start", () => {
		install();
	});
}
