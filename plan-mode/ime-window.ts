import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { StdinBuffer } from "@earendil-works/pi-tui";

export type ImeWindow = "prompt" | "browse" | "comment";

let current: ImeWindow | undefined;
let focused = false;
let focusEpoch = 0;
let sent: ImeWindow | undefined;
let handler: (window: ImeWindow) => void = () => {};
let cancel = () => {};
let stopObserving: (() => void) | undefined;

export function setImeWindowHandler(next: (window: ImeWindow) => void): void {
	handler = next;
}

function flush(): void {
	if (!focused || !current || current === sent) return;
	sent = current;
	handler(current);
}

export function setImeTerminalFocus(next: boolean): void {
	if (focused === next) return;
	focused = next;
	if (next) focusEpoch++;
	if (!next) {
		sent = undefined;
		cancel();
	} else flush();
}

export function handleImeTerminalInput(data: string): void {
	if (data === "\x1b[I") setImeTerminalFocus(true);
	if (data === "\x1b[O") setImeTerminalFocus(false);
}

// AltScreenTUI consumes focus before extension listeners. StdinBuffer emits
// bracketed paste separately, so its contents never enter the focus handler.
export function observeImeFocus(input: NodeJS.ReadableStream): void {
	stopObserving?.();
	const parser = new StdinBuffer();
	parser.on("data", handleImeTerminalInput);
	const onData = (chunk: Buffer | string) => parser.process(chunk);
	input.on("data", onData);
	stopObserving = () => {
		input.off("data", onData);
		parser.destroy();
	};
}

export function resetImeWindow(): void {
	stopObserving?.();
	stopObserving = undefined;
	cancel();
	focused = false;
	current = sent = undefined;
}

export function beginImeReview(): void {
	cancel();
	current = sent = undefined;
}

/** 只在逻辑窗口变化时通知输入法，避免点击输入框内部反复切换。 */
export function activateImeWindow(window: ImeWindow): void {
	current = window;
	flush();
	// 审阅结束后不在每次切回终端时覆盖普通提示框的输入法。
	if (window === "prompt") current = undefined;
}

export function installLiveImeWindow(): void {
	resetImeWindow();
	const owner = randomUUID();
	const directory = join(homedir(), "Library/Rime");
	const lease = join(directory, `pi-ime-focus-${owner}`);
	let child: ChildProcess | undefined;
	cancel = () => {
		child?.kill();
		child = undefined;
		try { rmSync(lease, { force: true }); } catch { /* IME integration is optional. */ }
	};
	setImeWindowHandler((window) => {
		if (process.platform !== "darwin" || process.env.NODE_TEST_CONTEXT || process.env.PI_PLAN_IME === "off") return;
		cancel();
		try {
			const request = `${window} ${Date.now()} ${owner} ${focusEpoch}\n`;
			writeFileSync(lease, request);
			writeFileSync(join(directory, "pi-ime-window.request"), request);
			child = spawn("osascript", ["-e", 'tell application "System Events" to key code 79'], { stdio: "ignore" });
			const launched = child;
			child.on("error", () => { if (child === launched) cancel(); });
			child.unref();
		} catch {
			cancel();
			// 没有辅助功能权限时不打断审阅；右 Command 仍可手动切换。
		}
	});
}
