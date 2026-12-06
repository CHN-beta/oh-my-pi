import * as fs from "node:fs/promises";
import * as path from "node:path";
import { normalizeAudioMimeType } from "@oh-my-pi/pi-ai/providers/vision-guard";
import { formatBytes } from "@oh-my-pi/pi-utils";

/** Maximum raw audio file size accepted for inline model input (20 MiB, aligned with Gemini inline data). */
export const MAX_AUDIO_INPUT_BYTES = 20 * 1024 * 1024;

/** Maximum number of audio clips attached to a single user message. */
export const MAX_AUDIO_BLOCKS_PER_MESSAGE = 5;

/**
 * Unambiguous audio file extensions for local filesystem paths (`@xxx.mp3`, `read`, CLI).
 * Container extensions `.mp4` and `.webm` are intentionally excluded here so `isVideoPath`
 * continues to handle local video files without conflict.
 */
export const SUPPORTED_AUDIO_EXTENSIONS = new Set([
	".mp3",
	".wav",
	".m4a",
	".ogg",
	".opus",
	".flac",
	".aac",
	".aiff",
	".aif",
	".weba",
]);

const EXTENSION_TO_MIME: Record<string, string> = {
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".m4a": "audio/mp4",
	".ogg": "audio/ogg",
	".opus": "audio/opus",
	".flac": "audio/flac",
	".aac": "audio/aac",
	".aiff": "audio/aiff",
	".aif": "audio/aiff",
	".weba": "audio/webm",
	".webm": "audio/webm",
	".mp4": "audio/mp4",
};

export function isSupportedAudioExtension(filePath: string): boolean {
	const ext = path.extname(filePath).toLowerCase();
	return SUPPORTED_AUDIO_EXTENSIONS.has(ext);
}

/**
 * Detect audio MIME type from leading file bytes and optional file extension.
 * Returns null if the bytes do not match a known audio container/codec.
 */
export function detectAudioMimeFromBytes(bytes: Uint8Array, ext?: string): string | null {
	const lowerExt = ext?.toLowerCase();
	if (bytes.length >= 12) {
		// RIFF....WAVE -> audio/wav
		if (
			bytes[0] === 0x52 &&
			bytes[1] === 0x49 &&
			bytes[2] === 0x46 &&
			bytes[3] === 0x46 &&
			bytes[8] === 0x57 &&
			bytes[9] === 0x41 &&
			bytes[10] === 0x56 &&
			bytes[11] === 0x45
		) {
			return "audio/wav";
		}
		// FORM....AIFF / AIFC -> audio/aiff
		if (
			bytes[0] === 0x46 &&
			bytes[1] === 0x4f &&
			bytes[2] === 0x52 &&
			bytes[3] === 0x4d &&
			bytes[8] === 0x41 &&
			bytes[9] === 0x49 &&
			bytes[10] === 0x46 &&
			(bytes[11] === 0x46 || bytes[11] === 0x43)
		) {
			return "audio/aiff";
		}
		// ISO BMFF: ....ftyp -> audio/mp4 for .m4a/.aac/.mp4
		if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
			if (lowerExt === ".m4a" || lowerExt === ".aac" || lowerExt === ".mp4") {
				return "audio/mp4";
			}
		}
	}
	if (bytes.length >= 4) {
		// OggS -> audio/ogg (or audio/opus for .opus)
		if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
			return lowerExt === ".opus" ? "audio/opus" : "audio/ogg";
		}
		// fLaC -> audio/flac
		if (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) {
			return "audio/flac";
		}
		// EBML header 1A 45 DF A3 -> audio/webm only for .weba or explicit .webm audio fallback
		if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
			if (lowerExt === ".weba" || lowerExt === ".webm") {
				return "audio/webm";
			}
		}
	}
	if (bytes.length >= 3) {
		// ID3 tag -> audio/mpeg
		if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
			return "audio/mpeg";
		}
	}
	if (bytes.length >= 2) {
		// ADTS AAC syncword: 0xFFFx where layer bits (b[1] & 0x06) === 0x00
		if (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) {
			return "audio/aac";
		}
		// MPEG audio frame sync: 11 sync bits + non-zero layer bits
		if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0x00) {
			return "audio/mpeg";
		}
	}
	if (lowerExt && SUPPORTED_AUDIO_EXTENSIONS.has(lowerExt)) {
		return EXTENSION_TO_MIME[lowerExt] ?? null;
	}
	return null;
}

/**
 * Detect audio MIME type for a local file path.
 * Only probes files with unambiguous audio extensions (preserving `.mp4`/`.webm` for video).
 */
export async function detectAudioMimeFromPath(filePath: string): Promise<string | null> {
	const ext = path.extname(filePath).toLowerCase();
	if (!SUPPORTED_AUDIO_EXTENSIONS.has(ext)) return null;
	try {
		const handle = await fs.open(filePath, "r");
		try {
			const header = new Uint8Array(16);
			const { bytesRead } = await handle.read(header, 0, header.length, 0);
			if (bytesRead === 0) return null;
			return detectAudioMimeFromBytes(header.subarray(0, bytesRead), ext);
		} finally {
			await handle.close();
		}
	} catch {
		return null;
	}
}

export interface LoadedAudioInput {
	data: string;
	mimeType: string;
	byteSize: number;
	textNote: string;
}

/** Load and validate a local audio file for inline model input. */
export async function loadAudioInput(options: {
	path: string;
	resolvedPath: string;
	maxBytes?: number;
	mimeTypeOverride?: string;
}): Promise<LoadedAudioInput> {
	const maxBytes = options.maxBytes ?? MAX_AUDIO_INPUT_BYTES;
	const stat = await fs.stat(options.resolvedPath);
	if (stat.size === 0) {
		throw new Error(`Audio file is empty: ${options.path}`);
	}
	if (stat.size > maxBytes) {
		throw new Error(
			`Audio file exceeds maximum size (${formatBytes(stat.size)} > ${formatBytes(maxBytes)}): ${options.path}`,
		);
	}
	const bytes = await fs.readFile(options.resolvedPath);
	const ext = path.extname(options.resolvedPath).toLowerCase();
	const detected = options.mimeTypeOverride
		? normalizeAudioMimeType(options.mimeTypeOverride)
		: detectAudioMimeFromBytes(bytes, ext);
	if (!detected) {
		throw new Error(`Unsupported or unrecognized audio format: ${options.path}`);
	}
	return {
		data: bytes.toString("base64"),
		mimeType: detected,
		byteSize: bytes.length,
		textNote: `Read audio file [${detected}, ${formatBytes(bytes.length)}]`,
	};
}

/**
 * Conservative token estimate for an audio clip.
 * Gemini bills ~32 tokens/second (~1,920 tokens/minute). When duration is unknown,
 * estimate from decoded byte size (~250 bytes/token).
 */
export function estimateAudioTokens(audio: { data: string; durationMs?: number }): number {
	if (typeof audio.durationMs === "number" && audio.durationMs > 0) {
		return Math.max(32, Math.ceil((audio.durationMs / 1000) * 32));
	}
	const decodedBytes = Math.floor((audio.data.length * 3) / 4);
	return Math.max(32, Math.ceil(decodedBytes / 250));
}
