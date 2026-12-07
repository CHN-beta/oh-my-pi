import { describe, expect, it } from "bun:test";
import { buildModel } from "../src/build";
import { resolveCatalogPolicy } from "../src/compat/catalog-policy";
import { resolveCompatProvider } from "../src/compat/resolve";
import { resolveImageCountBudget } from "../src/compat/request-size";
import { buildModelReferenceIndex, resolveModelReference } from "../src/identity/reference";
import type { Model, ModelSpec } from "../src/types";

function proxySpec(
	id: string,
	overrides: Partial<ModelSpec<"openai-completions">> = {},
): ModelSpec<"openai-completions"> {
	return {
		id,
		name: id,
		api: "openai-completions",
		provider: "cliproxyapi",
		baseUrl: "https://proxy.example.com/v1",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 10, output: 20, cacheRead: 1, cacheWrite: 2 },
		contextWindow: 128000,
		maxTokens: 16384,
		compatProvider: "auto",
		...overrides,
	};
}

describe("compatProvider", () => {
	it("maps auto deterministically by identity class and leaves qwen/mistral unmapped", () => {
		expect(resolveCompatProvider({ compatProvider: "auto" }, { class: "gemini" })).toBe("google");
		expect(resolveCompatProvider({ compatProvider: "auto" }, { class: "openai" })).toBe("openai");
		expect(resolveCompatProvider({ compatProvider: "auto" }, { class: "anthropic" })).toBe("anthropic");
		expect(resolveCompatProvider({ compatProvider: "auto" }, { class: "deepseek" })).toBe("deepseek");
		expect(resolveCompatProvider({ compatProvider: "auto" }, { class: "xai" })).toBe("xai");
		expect(resolveCompatProvider({ compatProvider: "auto" }, { class: "kimi" })).toBe("moonshot");
		expect(resolveCompatProvider({ compatProvider: "auto" }, { class: "glm" })).toBe("zai");
		expect(resolveCompatProvider({ compatProvider: "auto" }, { class: "minimax" })).toBe("minimax");
		expect(resolveCompatProvider({ compatProvider: "auto" }, { class: "qwen" })).toBeUndefined();
		expect(resolveCompatProvider({ compatProvider: "auto" }, { class: "mistral" })).toBeUndefined();
		expect(resolveCompatProvider({ compatProvider: "none" }, { class: "openai" })).toBeUndefined();
		expect(resolveCompatProvider({ compatProvider: "" }, { class: "openai" })).toBeUndefined();
		expect(resolveCompatProvider({ compatProvider: "openrouter" }, { class: "mistral" })).toBe("openrouter");
	});

	it("moves DeepSeek extraBody.thinking into whenThinking so :off does not leak enabled thinking", () => {
		const model = buildModel(proxySpec("deepseek-reasoner"));
		expect(model.compat.extraBody?.thinking).toBeUndefined();
		expect(model.compat.whenThinking?.extraBody?.thinking).toEqual({ type: "enabled" });
		expect(model.compat.reasoningDisableMode).toBe("zai-thinking-disabled");
		expect(model.compat.supportsToolChoice).toBe(false);
		expect(model.compat.requiresAssistantContentForToolCalls).toBe(true);
		expect(model.compat.supportsStrictMode).toBe(true);
		// Proxy pricing must not be replaced by DeepSeek official USD pricing or off-peak schedule.
		expect(model.cost).toEqual({ input: 10, output: 20, cacheRead: 1, cacheWrite: 2 });
	});

	it("strips session headers on openai/xai compatProvider so proxy x-session-id stays intact", () => {
		const gpt = buildModel(proxySpec("gpt-5.4"));
		expect(gpt.compat.supportsDeveloperRole).toBe(true);
		expect(gpt.compat.supportsMultipleSystemMessages).toBe(true);
		expect(gpt.compat.supportsStrictMode).toBe(true);
		expect(gpt.compat.usesOpenAIToolCallIdLimit).toBe(true);
		expect(gpt.compat.promptCacheSessionHeader).toBeUndefined();
		expect(gpt.compat.officialEndpoint).toBeUndefined();

		const grok = buildModel(proxySpec("grok-4"));
		expect(grok.compat.promptCacheSessionHeader).toBeUndefined();
		expect(grok.compat.supportsPenaltyAndStopParams).toBe(false);
		expect(grok.compat.rejectRootObjectUnion).toBe(true);
		expect(grok.webSearch).toBeUndefined();
	});

	it("strips webSearch, promptCache, cost, and officialImageCountBudget while inheriting safe imageCountBudget", () => {
		const gemini = buildModel(proxySpec("gemini-4-argon"));
		expect(gemini.webSearch).toBeUndefined();
		expect(gemini.promptCache).toBeUndefined();
		expect(gemini.cost).toEqual({ input: 10, output: 20, cacheRead: 1, cacheWrite: 2 });
		expect(resolveImageCountBudget(gemini, false)).toBe(200);
		expect(resolveImageCountBudget(gemini, true)).toBe(200);

		const claude = buildModel(proxySpec("claude-opus-4-6"));
		expect(claude.webSearch).toBeUndefined();
		expect(claude.promptCache).toBeUndefined();
		expect(claude.thinking?.mode).toBe("effort");
		expect(resolveImageCountBudget(claude, false)).toBe(90);
		// officialImageCountBudget (600) must be stripped even if budgetedHost were true.
		expect(resolveImageCountBudget(claude, true)).toBe(90);

		const gpt = buildModel(proxySpec("gpt-5.4"));
		expect(resolveImageCountBudget(gpt, false)).toBe(200);

		const grok = buildModel(proxySpec("grok-4"));
		expect(resolveImageCountBudget(grok, false)).toBe(60);
	});

	it("keeps explicit compat overrides higher priority than compatProvider", () => {
		const model = buildModel(
			proxySpec("gpt-5.4", {
				compat: {
					supportsDeveloperRole: false,
					supportsStrictMode: false,
				},
			}),
		);
		expect(model.compat.supportsDeveloperRole).toBe(false);
		expect(model.compat.supportsStrictMode).toBe(false);
	});

	it("prefers matching provider in resolveModelReference when preferredProvider is supplied", () => {
		const openrouterEntry = {
			...buildModel(proxySpec("gpt-5.4", { provider: "openrouter", compatProvider: undefined })),
			contextWindow: 2_000_000,
			maxTokens: 128000,
		} as Model<"openai-completions">;
		const openaiEntry = {
			...buildModel(proxySpec("gpt-5.4", { provider: "openai", compatProvider: undefined })),
			contextWindow: 272000,
			maxTokens: 64000,
		} as Model<"openai-completions">;
		const index = buildModelReferenceIndex([openrouterEntry, openaiEntry]);
		expect(resolveModelReference("gpt-5.4", index)?.provider).toBe("openrouter");
		expect(resolveModelReference("gpt-5.4", index, "openai")?.provider).toBe("openai");
		expect(resolveModelReference("gpt-5.4", index, "openai")?.contextWindow).toBe(272000);
	});

	it("preserves base class-level catalog policies while still stripping unsafe alias catalog axes", () => {
		const claude = buildModel(proxySpec("claude-opus-4-6"));
		const claudePolicy = resolveCatalogPolicy(claude);
		expect(claudePolicy.classifierCotExtraction).toBe(true);
		expect(claudePolicy.thinkingLoopGuard).toBe("off");
		expect(claudePolicy.webSearch).toBeUndefined();
		expect(claudePolicy.promptCache).toBeUndefined();
		expect(claudePolicy.officialImageCountBudget).toBeUndefined();
		expect(claudePolicy.requestEncodings).toBeUndefined();
		expect(claudePolicy.inlineImageByteBudget).toBeUndefined();
		expect(claudePolicy.requestBodyByteLimit).toBeUndefined();

		const deepseek = buildModel(proxySpec("deepseek-reasoner"));
		const deepseekPolicy = resolveCatalogPolicy(deepseek);
		expect(deepseekPolicy.thinkingLoopGuard).toBe("semantic");
		expect(deepseekPolicy.officialImageCountBudget).toBeUndefined();

		// Non-reasoning DeepSeek must also strip extraBody.thinking so it does not leak.
		const deepseekChat = buildModel(proxySpec("deepseek-chat", { reasoning: false }));
		expect(deepseekChat.compat.extraBody?.thinking).toBeUndefined();
		expect(deepseekChat.compat.whenThinking).toBeUndefined();
	});

	it("strips first-party Anthropic wire flags on anthropic-messages proxy with compatProvider auto", () => {
		const claudeProxy = buildModel({
			id: "claude-opus-4-6",
			name: "claude-opus-4-6",
			api: "anthropic-messages",
			provider: "cliproxyapi",
			baseUrl: "https://proxy.example.com/v1",
			reasoning: true,
			input: ["text", "image"],
			cost: { input: 10, output: 20, cacheRead: 1, cacheWrite: 2 },
			contextWindow: 1_000_000,
			maxTokens: 128_000,
			compatProvider: "auto",
		});
		expect(claudeProxy.compat.firstPartyProvider).toBe(false);
		expect(claudeProxy.compat.officialEndpoint).toBe(false);
		expect(claudeProxy.compat.honorsClaudeCodeBetaKillSwitch).toBe(false);
	});
});
