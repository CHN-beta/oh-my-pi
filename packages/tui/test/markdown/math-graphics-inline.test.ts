import { afterEach, describe, expect, it } from "bun:test";
import { createRoot, signal } from "@oh-my-pi/pi-tui";
import { KITTY_PLACEHOLDER } from "@oh-my-pi/pi-tui/driver/images/kitty";
import { TerminalImages } from "@oh-my-pi/pi-tui/driver/images/store";
import { driverImages } from "@oh-my-pi/pi-tui/term/backend";
import type { PaintImages } from "@oh-my-pi/pi-tui/term/paint";
import {
	isTranscriptImage,
	plainTranscriptText,
	styleTranscriptCells,
	transcriptLine,
} from "@oh-my-pi/pi-tui/term/transcript-cells";
import { clearMathGraphicsCache, renderMarkdownFrame, whenMathRasterized } from "@oh-my-pi/pi-tui/text/markdown/index";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/index";
import { terminalCapabilities } from "../helpers/Utui1";

const theme = loadThemeSync("dark");

afterEach(() => {
	clearMathGraphicsCache();
});

function createKittyImages() {
	const caps = signal(
		terminalCapabilities({
			images: "kitty",
			kittyKeyboard: true,
			cell: { w: 10, h: 20 },
		}),
	);
	const placeholders = signal(true);
	const store = new TerminalImages({ capabilities: caps, placeholders });
	return { store, images: driverImages(store, caps) };
}

async function renderAfterRaster(source: string, width: number, images: PaintImages) {
	createRoot(dispose => {
		try {
			renderMarkdownFrame(source, width, { theme, images });
		} finally {
			dispose();
		}
	});
	await whenMathRasterized();
	return createRoot(dispose => {
		try {
			return renderMarkdownFrame(source, width, { theme, images });
		} finally {
			dispose();
		}
	});
}

describe("inline math graphics", () => {
	it("renders inline math as a single-row placeholder with surrounding prose intact", async () => {
		const { images } = createKittyImages();
		const frame = await renderAfterRaster("Energy is $E = mc^2$ in relativity.", 80, images);
		expect(frame.rows.length).toBe(1);
		const row = frame.rows[0]!;
		expect(row).toContain(KITTY_PLACEHOLDER);
		expect(isTranscriptImage(row)).toBe(false);
		expect(plainTranscriptText(row).trim()).toContain("Energy is");
		expect(plainTranscriptText(row).trim()).toContain("in relativity.");

		// Styling transcript cells must preserve placeholder glyphs intact.
		const styled = styleTranscriptCells(row, 0, 6, text => `\x1b[7m${text}\x1b[27m`);
		expect(styled).toContain(KITTY_PLACEHOLDER);
		expect(styled).toContain("\x1b[7mEnergy\x1b[27m");
	});

	it("skips inline math graphics inside headings, tables, and links", async () => {
		const { images } = createKittyImages();
		const heading = await renderAfterRaster("# Formula $x^2$", 80, images);
		expect(heading.rows.join("\n")).not.toContain(KITTY_PLACEHOLDER);

		const table = await renderAfterRaster("| Col |\n| --- |\n| $x^2$ |", 80, images);
		expect(table.rows.join("\n")).not.toContain(KITTY_PLACEHOLDER);

		const link = await renderAfterRaster("[see $x^2$](https://example.com)", 80, images);
		expect(link.rows.join("\n")).not.toContain(KITTY_PLACEHOLDER);
	});

	it("falls back to Unicode for overly tall inline formulas (matrices)", async () => {
		const { images } = createKittyImages();
		const matrix = "Inline $\\begin{pmatrix} a & b & c \\\\ d & e & f \\\\ g & h & i \\\\ j & k & l \\end{pmatrix}$ text.";
		const frame = await renderAfterRaster(matrix, 80, images);
		expect(frame.rows.join("\n")).not.toContain(KITTY_PLACEHOLDER);
	});

	it("preserves NFD combining diacritics and keeps plainTranscriptText aligned with transcriptLine", async () => {
		const { images } = createKittyImages();
		const frame = await renderAfterRaster("Cafe\u0301 has $E = mc^2$ re\u0301sume\u0301.", 80, images);
		expect(frame.rows.length).toBe(1);
		const row = frame.rows[0]!;
		expect(row).toContain(KITTY_PLACEHOLDER);
		expect(plainTranscriptText(row)).toBe(transcriptLine(row).text);
		expect(plainTranscriptText(row)).toContain("Cafe\u0301");
		expect(plainTranscriptText(row)).toContain("re\u0301sume\u0301");
	});
});
