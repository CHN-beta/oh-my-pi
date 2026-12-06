import { describe, expect, it } from "bun:test";
import type { AudioContent, Message } from "@oh-my-pi/pi-ai";
import { replaceLlmAudioWithText } from "../src/session/messages";
import { isAudioBlock, isExternalizableMediaPosition } from "../src/session/session-persistence";
import { detectAudioMimeFromBytes, estimateAudioTokens, isSupportedAudioExtension } from "../src/utils/audio-input";

describe("audio-input detection and helpers", () => {
	it("detects common audio formats from magic bytes", () => {
		// RIFF....WAVE
		const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
		expect(detectAudioMimeFromBytes(wav, ".wav")).toBe("audio/wav");

		// ID3
		const mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00]);
		expect(detectAudioMimeFromBytes(mp3, ".mp3")).toBe("audio/mpeg");

		// OggS
		const ogg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00]);
		expect(detectAudioMimeFromBytes(ogg, ".ogg")).toBe("audio/ogg");
		expect(detectAudioMimeFromBytes(ogg, ".opus")).toBe("audio/opus");

		// fLaC
		const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0x00]);
		expect(detectAudioMimeFromBytes(flac, ".flac")).toBe("audio/flac");

		// ISO BMFF ....ftyp
		const m4a = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
		expect(detectAudioMimeFromBytes(m4a, ".m4a")).toBe("audio/mp4");
	});

	it("keeps .mp4 and .webm out of unambiguous local audio extensions so video paths remain intact", () => {
		expect(isSupportedAudioExtension("voice.mp3")).toBe(true);
		expect(isSupportedAudioExtension("voice.wav")).toBe(true);
		expect(isSupportedAudioExtension("voice.m4a")).toBe(true);
		expect(isSupportedAudioExtension("clip.mp4")).toBe(false);
		expect(isSupportedAudioExtension("clip.webm")).toBe(false);
	});

	it("estimates audio tokens from durationMs or decoded byte size", () => {
		expect(estimateAudioTokens({ data: "AAAA", durationMs: 10_000 })).toBe(320);
		expect(estimateAudioTokens({ data: "A".repeat(4000) })).toBeGreaterThanOrEqual(12);
	});
});

describe("session persistence & message scrubbing for audio", () => {
	it("marks audio blocks in content and fileMention audio fields as externalizable", () => {
		const block: AudioContent = {
			type: "audio",
			data: "A".repeat(100),
			mimeType: "audio/webm",
		};
		expect(isAudioBlock(block)).toBe(true);
		expect(isExternalizableMediaPosition(block, "content")).toBe(true);
		expect(isExternalizableMediaPosition(block, "audio")).toBe(true);
		expect(isExternalizableMediaPosition(block, "other")).toBe(false);
	});

	it("replaces audio blocks with placeholder text in replaceLlmAudioWithText", () => {
		const messages: Message[] = [
			{
				role: "user",
				content: [
					{ type: "text", text: "Hello" },
					{ type: "audio", data: "ZmFrZQ==", mimeType: "audio/mpeg" },
				],
				timestamp: 1,
			},
		];
		const scrubbed = replaceLlmAudioWithText(messages, "[audio omitted]");
		expect(scrubbed).toHaveLength(1);
		expect(scrubbed[0]?.role).toBe("user");
		expect(scrubbed[0]?.content).toEqual([
			{ type: "text", text: "Hello" },
			{ type: "text", text: "[audio omitted]" },
		]);
	});
});
