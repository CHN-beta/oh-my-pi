/** @jsxImportSource @oh-my-pi/pi-tui */
import { afterEach, describe, expect, it } from "bun:test";
import { createRoot, signal } from "@oh-my-pi/pi-tui";
import { KITTY_PLACEHOLDER } from "@oh-my-pi/pi-tui/driver/images/kitty";
import { TerminalImages } from "@oh-my-pi/pi-tui/driver/images/store";
import { driverImages } from "@oh-my-pi/pi-tui/term/backend";
import { staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { renderBlock } from "@oh-my-pi/pi-tui/term/render";
import { isTranscriptImage } from "@oh-my-pi/pi-tui/term/transcript-cells";
import { clearMathGraphicsCache, renderMarkdownFrame, whenMathRasterized } from "@oh-my-pi/pi-tui/text/markdown/index";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/index";
import { terminalCapabilities } from "../helpers/Utui1";
import { KittyTerminal } from "kitty-vt-wasm";
import { memoryHost } from "../helpers/ttui1";

const theme = loadThemeSync("dark");

afterEach(() => {
	clearMathGraphicsCache();
});

function createKittyEnv() {
	const caps = signal(
		terminalCapabilities({
			images: "kitty",
			kittyKeyboard: true,
			cell: { w: 10, h: 20 },
		}),
	);
	const placeholders = signal(true);
	const store = new TerminalImages({ capabilities: caps, placeholders });
	const images = driverImages(store, caps);
	const env = { ...staticEnvironment(theme), images };
	return { store, images, env };
}

describe("md painter math graphics", () => {
	it("renders display math as Kitty placeholders and transmits image sequences", async () => {
		const { store, env } = createKittyEnv();
		const tree = <md text={"$$\n\\frac{1}{2} + \\frac{1}{3} = \\frac{5}{6}\n$$"} />;

		const initial = renderBlock(tree as never, 60, { env });
		expect(initial.rows.join("\n")).not.toContain(KITTY_PLACEHOLDER);

		await whenMathRasterized();

		const painted = renderBlock(tree as never, 60, { env });
		expect(painted.rows.some(row => row.includes(KITTY_PLACEHOLDER))).toBe(true);
		expect(painted.rows.some(row => isTranscriptImage(row))).toBe(true);

		const { uploads, commands } = store.takeSequences("main", painted.rows);
		expect(uploads).toContain("\x1b_G");
		expect(commands).toContain("U=1");
	});

	it("holds streaming stable boundary before a pending math block", async () => {
		const { images } = createKittyEnv();
		const source = "Intro paragraph.\n\n$$\n\\sum_{i=1}^n i = \\frac{n(n+1)}{2}\n$$\n\nTrailing";

		const pendingFrame = createRoot(dispose => {
			try {
				return renderMarkdownFrame(source, 60, { theme, stream: true, images });
			} finally {
				dispose();
			}
		});
		expect(pendingFrame.pendingMath).toBe(true);
		// Stable must stop before the display math block while it is still rasterizing.
		expect(pendingFrame.stable).toBeLessThan(pendingFrame.rows.length - 1);

		await whenMathRasterized();

		const readyFrame = createRoot(dispose => {
			try {
				return renderMarkdownFrame(source, 60, { theme, stream: true, images });
			} finally {
				dispose();
			}
		});
		expect(readyFrame.pendingMath).toBeUndefined();
		expect(readyFrame.rows.some(row => row.includes(KITTY_PLACEHOLDER))).toBe(true);
	});

	it("auto-repaints via TermBackend and registers Kitty unicode placements in kitty-vt-wasm", async () => {
		const vt = KittyTerminal.createSync({ columns: 80, rows: 24, scrollback: 100 });
		const hosted = await memoryHost(
			() => ({
				main: [
					<md text={"$$\n\\frac{a^2 + b^2}{c}\n$$\n\nInline $E = mc^2$ here."} />,
				],
			}),
			{
				terminal: {
					columns: vt.columns,
					rows: vt.rows,
					env: { PI_FORCE_IMAGE_PROTOCOL: "kitty", PI_KITTY_PLACEHOLDERS: "1" },
					onWrite: data => vt.write(data),
					cursor: () => vt.cursor,
				},
				host: {
					screen: () => "fullscreen",
					separator: () => 0,
					frameInterval: 0,
				},
			},
		);
		try {
			await whenMathRasterized();
			// Let the reactive repaint flush through the host.
			await Bun.sleep(10);
			const placements = vt.graphicsPlacements();
			expect(placements.length).toBeGreaterThanOrEqual(2);
			expect(placements.every(p => p.unicodePlacement === true)).toBe(true);
		} finally {
			hosted.host.stop();
		}
	});
});
