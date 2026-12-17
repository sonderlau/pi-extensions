import assert from "node:assert/strict";
import test from "node:test";

const { emphasizeModeStatus, tintStatus, wrapSetExtensionStatus } = await import("./mode-status-highlight.ts");

test("bolds a colored mode label without dropping its color", () => {
	const colored = "\x1b[32m⏵ bypass\x1b[39m";
	assert.equal(emphasizeModeStatus(colored), `\x1b[1m${colored}\x1b[22m`);
});

test("does not stack bold", () => {
	const once = emphasizeModeStatus("plan");
	assert.equal(emphasizeModeStatus(once), once);
});

test("gives plain status chips distinct colors and leaves unknown keys alone", () => {
	assert.equal(tintStatus("ponytail", "LITE"), "\x1b[38;5;150mLITE\x1b[0m");
	assert.equal(tintStatus("rewind", "1 checkpoint"), "\x1b[38;5;110m1 checkpoint\x1b[0m");
	assert.equal(tintStatus("ssh", "wingman:/data"), "\x1b[38;5;183mwingman:/data\x1b[0m");
	assert.equal(tintStatus("plan-mode", "plan"), "\x1b[1;38;5;178mplan\x1b[0m");
	assert.equal(tintStatus("other", "plain"), "plain");
});

test("does not recolor a status that already carries SGR", () => {
	const colored = "\x1b[32mponytail\x1b[39m";
	assert.equal(tintStatus("ponytail", colored), colored);
});

test("status wrapper tints once and stays idempotent", () => {
	const seen = [];
	const original = function (key, value) {
		seen.push([key, value]);
	};
	const wrapped = wrapSetExtensionStatus(original);
	const again = wrapSetExtensionStatus(wrapped);
	again.call({ marker: 1 }, "ssh", "host:/tmp");
	assert.deepEqual(seen, [["ssh", "\x1b[38;5;183mhost:/tmp\x1b[0m"]]);
});
