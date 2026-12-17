/**
 * compress-recover — keep the session alive when a model writes billion-context's
 * `compress` call as plain text instead of making a tool call.
 *
 * Seen with glm-5.4 on pi 1.9.0: the final message is `<compress>{ "content": ... }`
 * with stopReason "stop" and no toolCall. Nothing executes it, the context is
 * unchanged, and the run ends as if it were a normal answer. This hook spots that
 * message at turn end and continues the run with a hidden nudge, same contract as
 * background-settle (`turn_end` -> `{ entries, continue: true }`).
 */
import type { ExtensionAPI, TurnEndEvent } from "@earendil-works/pi-coding-agent";

const CUSTOM_TYPE = "compress-recover:retry";
export const MAX_RETRIES = 2;

// An opening compress tag (billion-context's own text trigger is `<acp_compress>`)
// followed by an object that starts with the `content` key. Prose that merely
// mentions the tag does not match.
const TEXT_CALL = /<(?:acp_)?compress>\s*\{\s*["']?content["']?\s*:/;

export function isUnexecutedCompress(message: unknown): boolean {
	const m = message as { role?: string; stopReason?: string; content?: unknown } | undefined;
	if (m?.role !== "assistant" || m.stopReason !== "stop" || !Array.isArray(m.content)) return false;
	if (m.content.some((part) => part?.type === "toolCall")) return false;
	return m.content.some((part) => part?.type === "text" && TEXT_CALL.test(String(part.text)));
}

export const RETRY_PROMPT = [
	"Your last message wrote the compress call as plain text (`<compress>{...}`).",
	"Text is never executed: nothing was compressed and the context is unchanged.",
	'Invoke the `compress` tool through function calling now, with the single argument `content`.',
	"Reuse the summary you already wrote. Do not write the call as message text, and do not wrap it in tags.",
	"After the tool result arrives, continue the task you were working on.",
].join("\n");

export default function compressRecover(pi: ExtensionAPI) {
	let retries = 0;

	pi.on("session_start", () => {
		retries = 0;
	});

	pi.on("turn_end", (event: TurnEndEvent, ctx) => {
		if (!isUnexecutedCompress(event.message)) {
			retries = 0;
			return;
		}
		if (retries >= MAX_RETRIES) {
			retries = 0;
			if (ctx.hasUI) ctx.ui.notify(`compress 连续 ${MAX_RETRIES} 次被模型写成文本，已停止自动重试`, "error");
			return;
		}
		retries += 1;
		if (ctx.hasUI) ctx.ui.notify(`compress 被写成了文本、未执行，自动要求重试（${retries}/${MAX_RETRIES}）`, "warning");
		return {
			entries: [
				...(event.entries ?? []),
				{ type: "custom_message" as const, customType: CUSTOM_TYPE, display: false, content: RETRY_PROMPT },
			],
			continue: true,
		};
	});
}
