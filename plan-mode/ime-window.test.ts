import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { spawnSync } from "node:child_process";
import { PassThrough } from "node:stream";
import { activateImeWindow, beginImeReview, handleImeTerminalInput, observeImeFocus, resetImeWindow, setImeWindowHandler } from "./ime-window.ts";

let seen: string[];
beforeEach(() => {
	resetImeWindow();
	seen = [];
	setImeWindowHandler((window) => seen.push(window));
});
afterEach(() => { resetImeWindow(); setImeWindowHandler(() => {}); });

test("tty focus bypasses viewport dispatch and ignores bracketed paste", () => {
	const tty = new PassThrough();
	observeImeFocus(tty);
	activateImeWindow("browse");
	tty.write("\x1b[200~");
	tty.write("\x1b[I");
	tty.write("\x1b[201~\x1b[");
	assert.deepEqual(seen, []);
	tty.write("I\x1b[O");
	activateImeWindow("comment");
	assert.deepEqual(seen, ["browse"]);
	tty.write("\x1b[I");
	assert.deepEqual(seen, ["browse", "comment"]);
	resetImeWindow();
	assert.equal(tty.listenerCount("data"), 0);
});

test("opening a review without confirmed terminal focus does not switch IME", () => {
	beginImeReview();
	activateImeWindow("browse");
	handleImeTerminalInput("x");
	assert.deepEqual(seen, []);
	handleImeTerminalInput("\x1b[I");
	assert.deepEqual(seen, ["browse"]);
});

test("another tab or app defers switching until this agent regains focus", () => {
	handleImeTerminalInput("\x1b[I");
	handleImeTerminalInput("\x1b[O");
	beginImeReview();
	activateImeWindow("browse");
	activateImeWindow("comment");
	assert.deepEqual(seen, []);
	handleImeTerminalInput("\x1b[I");
	handleImeTerminalInput("\x1b[I");
	activateImeWindow("comment");
	assert.deepEqual(seen, ["comment"]);
	handleImeTerminalInput("\x1b[O");
	handleImeTerminalInput("\x1b[I");
	assert.deepEqual(seen, ["comment", "comment"]);
});

test("review exit and session reset discard deferred switches", () => {
	beginImeReview();
	activateImeWindow("browse");
	activateImeWindow("prompt");
	handleImeTerminalInput("\x1b[I");
	assert.deepEqual(seen, []);
	beginImeReview();
	activateImeWindow("browse");
	activateImeWindow("prompt");
	handleImeTerminalInput("\x1b[O");
	handleImeTerminalInput("\x1b[I");
	assert.deepEqual(seen, ["browse", "prompt"]);
	beginImeReview();
	activateImeWindow("comment");
	resetImeWindow();
	handleImeTerminalInput("\x1b[I");
	assert.deepEqual(seen, ["browse", "prompt", "comment"]);
});

test("Rime validates focus leases and preserves per-window preferences", (t) => {
	const result = spawnSync("lua", [new URL("./rime/ime-window.test.lua", import.meta.url).pathname, new URL("./rime/pi_ime_window.lua", import.meta.url).pathname], { encoding: "utf8" });
	if (result.error && "code" in result.error && result.error.code === "ENOENT") return t.skip("Lua is not installed");
	assert.ifError(result.error);
	assert.equal(result.status, 0, result.stderr || result.stdout);
});
