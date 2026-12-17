/**
 * /effort — set the thinking level, offering only the levels the current
 * model actually supports. Support comes from the model's thinkingLevelMap:
 * a null value marks a level unsupported; unmapped levels use the provider
 * default through high, while xhigh/max need explicit entries.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Level = Parameters<ExtensionAPI["setThinkingLevel"]>[0];

const LEVELS: Level[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

type LevelMap = Partial<Record<Level, string | null>> | undefined;

export function supportedLevels(
	model: { reasoning?: boolean; thinkingLevelMap?: LevelMap } | undefined,
): Level[] {
	if (!model || !model.reasoning) return ["off"];
	const map = model.thinkingLevelMap;
	return LEVELS.filter((level) => {
		const mapped = map?.[level];
		if (mapped !== undefined) return mapped !== null;
		return level !== "xhigh" && level !== "max";
	});
}

export default function effortCommand(pi: ExtensionAPI) {
	pi.registerCommand("effort", {
		description: "Set thinking level (offers only levels this model supports)",
		handler: async (args, ctx) => {
			const levels = supportedLevels(ctx.model);
			const current = pi.getThinkingLevel();

			const arg = args.trim().toLowerCase() as Level;
			if (arg) {
				if (!levels.includes(arg)) {
					ctx.ui.notify(
						`"${arg}" is not supported by ${ctx.model?.name ?? "this model"}. Available: ${levels.join(", ")}`,
						"error",
					);
					return;
				}
				pi.setThinkingLevel(arg);
				return;
			}

			if (ctx.mode !== "tui") {
				ctx.ui.notify(`Current: ${current}. Available: ${levels.join(", ")}. Use /effort <level>.`, "info");
				return;
			}
			const choice = await ctx.ui.select(`Thinking level — current: ${current}`, levels);
			if (choice) pi.setThinkingLevel(choice);
		},
	});
}
