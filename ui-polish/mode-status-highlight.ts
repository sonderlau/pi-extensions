/**
 * Footer status chips (plan-mode, ponytail, rewind, ssh) publish plain or dim
 * text. Zentui keeps that text when the key's color mode is "original", so a
 * color baked in here survives. plan-mode stays bold: the mode name is a
 * safety signal, not decoration. Bold survives fg's foreground reset (\x1b[39m).
 */
import { InteractiveMode, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MARK = Symbol.for("sonderlau.mode-status-highlight");

/** 256-color indexes that stay readable on the nightfox black. */
export const STATUS_COLORS: Record<string, string> = {
	"plan-mode": "178",
	ponytail: "150",
	rewind: "110",
	ssh: "183",
};

export function emphasizeModeStatus(text: string): string {
	if (text.includes("\x1b[1m")) return text;
	return `\x1b[1m${text}\x1b[22m`;
}

export function tintStatus(key: string, value: string): string {
	if (value.includes("\x1b[")) {
		return key === "plan-mode" ? emphasizeModeStatus(value) : value;
	}
	const color = STATUS_COLORS[key];
	if (!color) return value;
	const bold = key === "plan-mode" ? "1;" : "";
	return `\x1b[${bold}38;5;${color}m${value}\x1b[0m`;
}

type SetStatus = (this: unknown, key: string, value: string | undefined) => void;

export function wrapSetExtensionStatus(original: SetStatus): SetStatus & { [MARK]?: boolean } {
	const wrapped: SetStatus = function (this: unknown, key, value) {
		const next = typeof value === "string" ? tintStatus(key, value) : value;
		return original.call(this, key, next);
	};
	(wrapped as SetStatus & { [MARK]?: boolean })[MARK] = true;
	return wrapped as SetStatus & { [MARK]?: boolean };
}

export function installStatusTint(proto: { setExtensionStatus?: SetStatus & { [MARK]?: boolean } } | undefined): void {
	if (!proto || typeof proto.setExtensionStatus !== "function" || proto.setExtensionStatus[MARK]) return;
	proto.setExtensionStatus = wrapSetExtensionStatus(proto.setExtensionStatus);
}

export default function modeStatusHighlight(_pi: ExtensionAPI) {
	// Factories run before session_start, so the prototype patch sees the
	// first setStatus (pir's SSH line is published from an earlier handler).
	installStatusTint(InteractiveMode?.prototype);
}
