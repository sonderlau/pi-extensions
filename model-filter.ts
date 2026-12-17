import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";

export default function modelFilter(pi: ExtensionAPI) {
	pi.registerProvider("xai", {
		models: getBuiltinModels("xai").filter((model) => model.id !== "grok-4.3" && model.id !== "grok-4.5"),
	});
	pi.registerProvider("zai-coding-cn", {
		models: getBuiltinModels("zai-coding-cn").filter((model) => model.id !== "glm-5.3" && model.id !== "glm-5.3-flash"),
	});
}
