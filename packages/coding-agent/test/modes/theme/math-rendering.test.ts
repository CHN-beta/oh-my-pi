import { afterEach, describe, expect, it } from "bun:test";
import { createRoot, signal } from "@oh-my-pi/pi-tui";
import type { TerminalCapabilities } from "@oh-my-pi/pi-tui/driver/contract";
import { KITTY_PLACEHOLDER } from "@oh-my-pi/pi-tui/driver/images/kitty";
import { TerminalImages } from "@oh-my-pi/pi-tui/driver/images/store";
import { driverImages } from "@oh-my-pi/pi-tui/term/backend";
import {
	clearMathGraphicsCache,
	markdownLook,
	renderMarkdownFrame,
	setMarkdownLook,
	whenMathRasterized,
} from "@oh-my-pi/pi-tui/text/markdown/index";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/index";
import { staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { renderBlock } from "@oh-my-pi/pi-tui/term/render";
import "../../../src/ui/styles/messages";
import { AssistantMessageBlock } from "../../../src/ui/transcript/messages/assistant-message";
import { assistantMessage } from "../../helpers/ucodingagen12";
import { cfgTuiRenderMath } from "@oh-my-pi/pi-coding-agent/modes/settings";

const theme = loadThemeSync("dark");
const originalLook = markdownLook();

afterEach(() => {
	setMarkdownLook(originalLook);
	clearMathGraphicsCache();
});

function createKittyImages() {
	const caps = signal<TerminalCapabilities>({
		truecolor: true,
		colors: 16_777_216,
		kittyKeyboard: true,
		bracketedPaste: true,
		synchronizedOutput: true,
		hyperlinks: true,
		images: "kitty",
		textSizing: false,
		dark: true,
		multiplexer: null,
		cell: { w: 10, h: 20 },
		background: null,
		tsp: false,
		emoji: { vs16Wide: false, bareFits: false },
		styledUnderlines: false,
		cellAspect: null,
		italics: false,
		glyphs: false,
	});
	const placeholders = signal(true);
	const store = new TerminalImages({ capabilities: caps, placeholders });
	return driverImages(store, caps);
}

describe("tui.renderMath setting and MarkdownLook.math", () => {
	it("defaults tui.renderMath to true", () => {
		expect(cfgTuiRenderMath.id).toBe("tui.renderMath");
		expect(cfgTuiRenderMath.default).toBe(true);
	});

	it("disables math graphics when MarkdownLook.math is false", async () => {
		const images = createKittyImages();
		setMarkdownLook({ ...originalLook, math: false });

		const frame = createRoot(dispose => {
			try {
				return renderMarkdownFrame("$$\nx^2 + y^2 = z^2\n$$", 60, { theme, images });
			} finally {
				dispose();
			}
		});
		await whenMathRasterized();
		expect(frame.pendingMath).toBeUndefined();
		expect(frame.rows.join("\n")).not.toContain(KITTY_PLACEHOLDER);
	});

	it("renders math graphics when MarkdownLook.math is true", async () => {
		const images = createKittyImages();
		setMarkdownLook({ ...originalLook, math: true });

		createRoot(dispose => {
			try {
				renderMarkdownFrame("$$\nx^2 + y^2 = z^2\n$$", 60, { theme, images });
			} finally {
				dispose();
			}
		});
		await whenMathRasterized();

		const frame = createRoot(dispose => {
			try {
				return renderMarkdownFrame("$$\nx^2 + y^2 = z^2\n$$", 60, { theme, images });
			} finally {
				dispose();
			}
		});
		expect(frame.rows.some(row => row.includes(KITTY_PLACEHOLDER))).toBe(true);
	});

	it("does not freeze pendingMath in AssistantMessageBlock kCompleted and invalidates when cellsSupported flips", async () => {
		const caps = signal<TerminalCapabilities>({
			truecolor: true,
			colors: 16_777_216,
			kittyKeyboard: true,
			bracketedPaste: true,
			synchronizedOutput: true,
			hyperlinks: true,
			images: "kitty",
			textSizing: false,
			dark: true,
			multiplexer: null,
			cell: { w: 10, h: 20 },
			background: null,
			tsp: false,
			emoji: { vs16Wide: false, bareFits: false },
			styledUnderlines: false,
			cellAspect: null,
			italics: false,
			glyphs: false,
		});
		const placeholders = signal(false);
		const store = new TerminalImages({ capabilities: caps, placeholders });
		const images = driverImages(store, caps);
		const env = { ...staticEnvironment(theme), images };

		const msg = assistantMessage([{ type: "text", text: "$$\n\\frac{a}{b}\n$$" }], { timestamp: Date.now() });
		const node = AssistantMessageBlock({
			model: { message: signal(msg), finalized: signal(true) },
		}) as never;

		// First render with placeholders disabled: cached in kCompleted without touches.
		const withoutPlaceholders = renderBlock(node, 60, { env });
		expect(withoutPlaceholders.rows.join("\n")).not.toContain(KITTY_PLACEHOLDER);

		// Flip cellsSupported to true: must invalidate kCompleted and start rasterization (pendingMath).
		placeholders.set(true);
		const pending = renderBlock(node, 60, { env });
		expect(pending.rows.join("\n")).not.toContain(KITTY_PLACEHOLDER);

		await whenMathRasterized();

		// After rasterization completes, must switch to Kitty placeholder graphics.
		const ready = renderBlock(node, 60, { env });
		expect(ready.rows.some(row => row.includes(KITTY_PLACEHOLDER))).toBe(true);
	});
});
