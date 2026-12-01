import { afterEach, describe, expect, it } from "bun:test";
import { createRoot, signal } from "@oh-my-pi/pi-tui";
import { KITTY_PLACEHOLDER } from "@oh-my-pi/pi-tui/driver/images/kitty";
import { TerminalImages } from "@oh-my-pi/pi-tui/driver/images/store";
import { driverImages } from "@oh-my-pi/pi-tui/term/backend";
import {
	clearMathGraphicsCache,
	rasterizeLatex,
	resolveMathGraphic,
	whenMathRasterized,
} from "@oh-my-pi/pi-tui/text/markdown/index";
import { terminalCapabilities } from "../helpers/Utui1";

afterEach(() => {
	clearMathGraphicsCache();
});

function createPaintImages(supported: boolean) {
	const caps = signal(
		terminalCapabilities({
			images: supported ? "kitty" : null,
			kittyKeyboard: true,
			cell: { w: 10, h: 20 },
		}),
	);
	const placeholders = signal(supported);
	const store = new TerminalImages({ capabilities: caps, placeholders });
	return { store, images: driverImages(store, caps) };
}

describe("rasterizeLatex", () => {
	it("rasterizes a display LaTeX formula to a valid PNG", async () => {
		const raster = await rasterizeLatex({
			latex: "\\frac{a^2 + b^2}{c}",
			display: true,
			color: "#e6edf3",
			emPx: 20,
			maxWidthPx: 800,
			maxHeightPx: 480,
		});
		expect(raster).not.toBeNull();
		expect(raster!.widthPx).toBeGreaterThan(0);
		expect(raster!.heightPx).toBeGreaterThan(0);
		expect(raster!.deviceScale).toBe(2);
		expect(raster!.fitScale).toBeGreaterThan(0);
		expect(raster!.fitScale).toBeLessThanOrEqual(1);
		const bytes = Buffer.from(raster!.base64Data, "base64");
		expect(bytes[0]).toBe(0x89);
		expect(bytes[1]).toBe(0x50);
		expect(bytes[2]).toBe(0x4e);
		expect(bytes[3]).toBe(0x47);
	});

	it("returns null for empty, invalid, or oversized LaTeX", async () => {
		const base = { display: true, color: "#ffffff", emPx: 20, maxWidthPx: 400, maxHeightPx: 200 };
		expect(await rasterizeLatex({ ...base, latex: "   " })).toBeNull();
		expect(await rasterizeLatex({ ...base, latex: "\\notacommand{x}" })).toBeNull();
		expect(await rasterizeLatex({ ...base, latex: "x".repeat(25_000) })).toBeNull();
	});
});

describe("resolveMathGraphic", () => {
	it("returns fallback immediately when Kitty placeholders are unsupported", () => {
		const { images } = createPaintImages(false);
		const result = createRoot(dispose => {
			try {
				return resolveMathGraphic("x^2", true, 60, "#ffffff", images);
			} finally {
				dispose();
			}
		});
		expect(result.kind).toBe("fallback");
	});

	it("transitions from pending to ready and emits unbudgeted Kitty placeholder rows", async () => {
		const { store, images } = createPaintImages(true);
		const first = createRoot(dispose => {
			try {
				return resolveMathGraphic("\\int_0^1 x^2\\,dx", true, 60, "#ffffff", images);
			} finally {
				dispose();
			}
		});
		expect(first.kind).toBe("pending");

		await whenMathRasterized();

		const second = createRoot(dispose => {
			try {
				return resolveMathGraphic("\\int_0^1 x^2\\,dx", true, 60, "#ffffff", images);
			} finally {
				dispose();
			}
		});
		expect(second.kind).toBe("ready");
		if (second.kind === "ready") {
			expect(second.lines.length).toBeGreaterThan(0);
			expect(second.lines[0]).toContain(KITTY_PLACEHOLDER);
			expect(second.touch.request.unbudgeted).toBe(true);
			expect(second.touch.request.cells).toBe(true);
			expect(second.touch.source.key).toBe("math|d|#ffffff|\\int_0^1 x^2\\,dx");
		}
		expect(store.settle()).toBe(false);
	});
});
