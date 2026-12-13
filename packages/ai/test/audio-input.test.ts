import { describe, expect, it } from "bun:test";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { convertMessages as convertGoogleMessages } from "../src/providers/google-shared";
import { convertMessages as convertOpenAICompletionsMessages } from "../src/providers/openai-completions";
import { convertResponsesInputContent, encodeResponsesToolResultOutput } from "../src/providers/openai-shared";
import { isReplayTurnBoundary } from "../src/providers/transform-messages";
import {
	audioMimeToOpenAIFormat,
	joinTextWithMediaPlaceholders,
	NON_AUDIO_PLACEHOLDER,
	NON_VISION_IMAGE_PLACEHOLDER,
	normalizeAudioMimeType,
	partitionMediaContent,
	sendsAudioInputOnWire,
} from "../src/providers/vision-guard";
import type { AudioContent, Context, Model } from "../src/types";
import { UNRESOLVED_BLOB_AUDIO_PLACEHOLDER } from "../src/utils/blob-ref";

const SAMPLE_AUDIO: AudioContent = {
	type: "audio",
	data: Buffer.from("fake-audio-bytes").toString("base64"),
	mimeType: "audio/webm;codecs=opus",
	durationMs: 3200,
	filename: "voice.webm",
};

const UNRESOLVED_AUDIO: AudioContent = {
	type: "audio",
	data: `blob:sha256:${"a".repeat(64)}`,
	mimeType: "audio/mpeg",
};

function makeGoogleModel(input: ("text" | "image" | "audio")[]): Model<"google-generative-ai"> {
	return buildModel({
		id: "gemini-4-neon",
		name: "Gemini 4 Neon",
		api: "google-generative-ai",
		provider: "google",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
		reasoning: true,
		input,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_000_000,
		maxTokens: 65536,
	});
}

describe("audio MIME normalization & vision-guard helpers", () => {
	it("normalizes MIME types and strips codec parameters", () => {
		expect(normalizeAudioMimeType("audio/webm;codecs=opus")).toBe("audio/webm");
		expect(normalizeAudioMimeType("AUDIO/X-M4A")).toBe("audio/mp4");
		expect(normalizeAudioMimeType("audio/mp3")).toBe("audio/mpeg");
		expect(normalizeAudioMimeType("audio/x-wav")).toBe("audio/wav");
		expect(normalizeAudioMimeType("audio/x-flac")).toBe("audio/flac");
		expect(normalizeAudioMimeType("audio/x-aiff")).toBe("audio/aiff");
	});

	it("maps audio MIME types to OpenAI input_audio.format", () => {
		expect(audioMimeToOpenAIFormat("audio/mpeg")).toBe("mp3");
		expect(audioMimeToOpenAIFormat("audio/mp3")).toBe("mp3");
		expect(audioMimeToOpenAIFormat("audio/wav")).toBe("wav");
		expect(audioMimeToOpenAIFormat("audio/webm;codecs=opus")).toBe("webm");
		expect(audioMimeToOpenAIFormat("audio/ogg;codecs=opus")).toBe("ogg");
		expect(audioMimeToOpenAIFormat("audio/mp4")).toBe("mp4");
		expect(audioMimeToOpenAIFormat("audio/x-m4a")).toBe("mp4");
		expect(audioMimeToOpenAIFormat("audio/aac")).toBe("aac");
		expect(audioMimeToOpenAIFormat("audio/flac")).toBe("flac");
		expect(audioMimeToOpenAIFormat("audio/aiff")).toBe("aiff");
		expect(audioMimeToOpenAIFormat("audio/opus")).toBe("opus");
	});

	it("partitions media content and joins placeholders", () => {
		const res = partitionMediaContent(
			[
				{ type: "text", text: "listen" },
				{ type: "image", data: "img", mimeType: "image/png" },
				SAMPLE_AUDIO,
			],
			{ supportsImages: false, supportsAudio: false },
		);
		expect(res.textBlocks).toHaveLength(1);
		expect(res.imageBlocks).toHaveLength(0);
		expect(res.audioBlocks).toHaveLength(0);
		expect(res.omittedImages).toBe(true);
		expect(res.omittedAudio).toBe(true);
		expect(joinTextWithMediaPlaceholders("listen", true, true)).toBe(
			`listen\n${NON_VISION_IMAGE_PLACEHOLDER}\n${NON_AUDIO_PLACEHOLDER}`,
		);
	});

	it("checks sendsAudioInputOnWire against model.input", () => {
		expect(sendsAudioInputOnWire(makeGoogleModel(["text", "image", "audio"]))).toBe(true);
		expect(sendsAudioInputOnWire(makeGoogleModel(["text", "image"]))).toBe(false);
	});
});

describe("OpenAI Responses audio encoding", () => {
	it("encodes AudioContent as input_audio when supportsAudio is true", () => {
		const parts = convertResponsesInputContent(
			[{ type: "text", text: "Transcribe this" }, SAMPLE_AUDIO],
			true,
			false,
			false,
			true,
		);
		expect(parts).toEqual([
			{ type: "input_text", text: "Transcribe this" },
			{
				type: "input_audio",
				audio_url: `data:${SAMPLE_AUDIO.mimeType};base64,${SAMPLE_AUDIO.data}`,
			},
		]);
	});

	it("degrades AudioContent to NON_AUDIO_PLACEHOLDER when supportsAudio is false", () => {
		const parts = convertResponsesInputContent(
			[{ type: "text", text: "Transcribe this" }, SAMPLE_AUDIO],
			true,
			false,
			false,
			false,
		);
		expect(parts).toEqual([
			{ type: "input_text", text: "Transcribe this" },
			{ type: "input_text", text: NON_AUDIO_PLACEHOLDER },
		]);
	});

	it("degrades unresolved blob ref audio to UNRESOLVED_BLOB_AUDIO_PLACEHOLDER", () => {
		const parts = convertResponsesInputContent([UNRESOLVED_AUDIO], true, false, false, true);
		expect(parts).toEqual([{ type: "input_text", text: UNRESOLVED_BLOB_AUDIO_PLACEHOLDER }]);
	});
});

describe("Google Generative AI audio encoding", () => {
	it("encodes user AudioContent as inlineData with normalized MIME", () => {
		const model = makeGoogleModel(["text", "image", "audio"]);
		const context: Context = {
			messages: [
				{
					role: "user",
					content: [{ type: "text", text: "What did I say?" }, SAMPLE_AUDIO],
					timestamp: 1,
				},
			],
		};
		const contents = convertGoogleMessages(model, context);
		expect(contents).toHaveLength(1);
		expect(contents[0]?.parts).toEqual([
			{ text: "What did I say?" },
			{ inlineData: { mimeType: "audio/webm", data: SAMPLE_AUDIO.data } },
		]);
	});

	it("degrades user AudioContent to NON_AUDIO_PLACEHOLDER when model lacks audio modality", () => {
		const model = makeGoogleModel(["text", "image"]);
		const context: Context = {
			messages: [
				{
					role: "user",
					content: [{ type: "text", text: "What did I say?" }, SAMPLE_AUDIO],
					timestamp: 1,
				},
			],
		};
		const contents = convertGoogleMessages(model, context);
		expect(contents).toHaveLength(1);
		expect(contents[0]?.parts).toEqual([{ text: "What did I say?" }, { text: NON_AUDIO_PLACEHOLDER }]);
	});
});

function makeOpenAICompletionsModel(input: ("text" | "image" | "audio")[]): Model<"openai-completions"> {
	return buildModel({
		id: "gemini-4-neon",
		name: "Gemini 4 Neon",
		api: "openai-completions",
		provider: "cliproxyapi",
		baseUrl: "http://127.0.0.1:8317/v1",
		reasoning: true,
		input,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_000_000,
		maxTokens: 65536,
	});
}

describe("OpenAI Chat Completions audio encoding & toolResult hoisting", () => {
	it("encodes user AudioContent as input_audio and degrades when unsupported", () => {
		const audioModel = makeOpenAICompletionsModel(["text", "image", "audio"]);
		const textOnlyModel = makeOpenAICompletionsModel(["text", "image"]);
		const context: Context = {
			messages: [
				{
					role: "user",
					content: [{ type: "text", text: "Listen" }, SAMPLE_AUDIO],
					timestamp: 1,
				},
			],
		};

		const encoded = convertOpenAICompletionsMessages(audioModel, context, audioModel.compat);
		expect(encoded).toEqual([
			{
				role: "user",
				content: [
					{ type: "text", text: "Listen" },
					{ type: "input_audio", input_audio: { data: SAMPLE_AUDIO.data, format: "webm" } },
				],
			},
		]);

		const degraded = convertOpenAICompletionsMessages(textOnlyModel, context, textOnlyModel.compat);
		expect(degraded).toEqual([
			{
				role: "user",
				content: [
					{ type: "text", text: "Listen" },
					{ type: "text", text: NON_AUDIO_PLACEHOLDER },
				],
			},
		]);
	});

	it("hoists toolResult audio into a trailing user message when supported", () => {
		const audioModel = makeOpenAICompletionsModel(["text", "image", "audio"]);
		const context: Context = {
			messages: [
				{
					role: "assistant",
					content: [{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "clip.webm" } }],
					api: "openai-completions",
					provider: "cliproxyapi",
					model: "gemini-4-neon",
					usage: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "toolUse",
					timestamp: 1,
				},
				{
					role: "toolResult",
					toolCallId: "call_1",
					toolName: "read",
					content: [SAMPLE_AUDIO],
					isError: false,
					timestamp: 2,
				},
			],
		};

		const encoded = convertOpenAICompletionsMessages(audioModel, context, audioModel.compat);
		const toolMsg = encoded.find(m => m.role === "tool");
		expect(toolMsg).toBeDefined();
		expect(toolMsg?.content).toBe("(see attached audio)");
		const hoistedUser = encoded[encoded.length - 1];
		expect(hoistedUser?.role).toBe("user");
		expect(hoistedUser?.content).toEqual([
			{ type: "text", text: "Attached audio from tool result:" },
			{ type: "input_audio", input_audio: { data: SAMPLE_AUDIO.data, format: "webm" } },
		]);
	});
});

describe("OpenAI Responses encodeResponsesToolResultOutput audio handling", () => {
	it("encodes pure-audio and mixed-media tool results", () => {
		const audioOnlyModel = makeOpenAICompletionsModel(["text", "audio"]);
		const pureHoisted: unknown[] = [];
		const pureAudioResult = encodeResponsesToolResultOutput(
			{
				role: "toolResult",
				toolCallId: "call_1",
				toolName: "read",
				content: [SAMPLE_AUDIO],
				isError: false,
				timestamp: 1,
			},
			audioOnlyModel,
			false,
			pureHoisted as never,
		);
		expect(pureAudioResult.outputText).toBe("(audio attached in following user message)");
		expect(pureHoisted).toEqual([
			{ type: "input_text", text: "Attached audio from read:" },
			{ type: "input_audio", audio_url: `data:${SAMPLE_AUDIO.mimeType};base64,${SAMPLE_AUDIO.data}` },
		]);

		const mixedHoisted: unknown[] = [];
		const mixedResult = encodeResponsesToolResultOutput(
			{
				role: "toolResult",
				toolCallId: "call_2",
				toolName: "read",
				content: [{ type: "image", data: "img", mimeType: "image/png" }, SAMPLE_AUDIO],
				isError: false,
				timestamp: 2,
			},
			audioOnlyModel,
			false,
			mixedHoisted as never,
		);
		expect(mixedResult.outputText).toContain(NON_VISION_IMAGE_PLACEHOLDER);
		expect(mixedHoisted).toEqual([
			{ type: "input_text", text: "Attached audio from read:" },
			{ type: "input_audio", audio_url: `data:${SAMPLE_AUDIO.mimeType};base64,${SAMPLE_AUDIO.data}` },
		]);
	});
});

describe("transform-messages isReplayTurnBoundary", () => {
	it("treats audio-only user messages as valid replay turn boundaries", () => {
		expect(
			isReplayTurnBoundary({
				role: "user",
				content: [SAMPLE_AUDIO],
				timestamp: 1,
			}),
		).toBe(true);
	});
});
