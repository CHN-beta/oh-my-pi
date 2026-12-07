import { prefersAppendOnlyContext } from "@oh-my-pi/pi-catalog/compat/behavior";
import { resolveCompatProvider } from "@oh-my-pi/pi-catalog/compat/resolve";
import { classifyModel } from "@oh-my-pi/pi-catalog/compat/taxonomy";
import type { ModelIdentity } from "@oh-my-pi/pi-catalog/compat/types";
import { hasLocalLoopbackBaseUrl, hostMatchesUrl } from "@oh-my-pi/pi-catalog/hosts";

/** Provider metadata needed to resolve append-only context mode. */
export interface AppendOnlyContextModel {
	id?: string;
	provider: string;
	compatProvider?: string;
	identity?: Pick<ModelIdentity, "class">;
	baseUrl: string;
	/** Verbatim sparse compat config (explicit user intent), never the resolved record. */
	compatConfig?: object;
}

function shouldAutoEnableAppendOnlyContext(model: AppendOnlyContextModel | null | undefined): boolean {
	if (!model) return false;
	const effectiveProvider = model.compatProvider
		? (resolveCompatProvider(
				model,
				model.identity ?? (model.id ? classifyModel(model.provider, model.id) : { class: "unknown" }),
			) ?? model.provider)
		: model.provider;
	if (prefersAppendOnlyContext(effectiveProvider)) return true;
	if (hostMatchesUrl(model.baseUrl, "xiaomi")) return true;
	if (hasLocalLoopbackBaseUrl(model.baseUrl, { stripTrailingDot: false })) return true;
	return !!model.compatConfig && "supportsStore" in model.compatConfig && model.compatConfig.supportsStore === true;
}

/** Resolves whether append-only context should be active for a model and setting. */
export function shouldEnableAppendOnlyContext(
	setting: "auto" | "on" | "off" | undefined,
	model: AppendOnlyContextModel | null | undefined,
): boolean {
	switch (setting ?? "auto") {
		case "on":
			return true;
		case "off":
			return false;
		default:
			return shouldAutoEnableAppendOnlyContext(model);
	}
}
