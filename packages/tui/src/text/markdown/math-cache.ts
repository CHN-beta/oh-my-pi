/**
 * Reactive cache resolving LaTeX formulas to Kitty placeholder rows for Markdown.
 *
 * Markdown rendering runs synchronously inside a painter computation, while
 * rasterizing a formula is asynchronous. Each `(latex, display, color, cell, width)`
 * tuple owns a reactive {@link Signal} initialized to `undefined` (pending).
 * Reading that signal inside a painter subscribes that exact block; when
 * {@link rasterizeLatex} settles, setting the signal invalidates only the
 * affected block without global cache-epoch bumps.
 */

import { LRUCache } from "@oh-my-pi/pi-utils/lru";
import type { ImageRequest, ImageSource } from "../../driver/images/store";
import { type Signal, signal } from "../../reactive";
import type { PaintImages } from "../../term/paint";
import { type MathRaster, rasterizeLatex } from "./math-image";

/**
 * Tallest display formula, in terminal rows. A large matrix or `align`
 * environment would otherwise push the surrounding prose off screen.
 */
const MAX_DISPLAY_ROWS = 24;

/**
 * Smallest shrink an *inline* formula may receive and still be worth showing as
 * a graphic. An inline graphic has to fit inside one text row, so it is scaled
 * to the row's height; a formula whose natural height is much more than a row
 * (a matrix, a stacked system, a display-style operator with limits) would end
 * up an illegible smudge, and keeps the Unicode form instead.
 */
const MIN_INLINE_FIT_SCALE = 0.6;

/** Bounded by entry count and by the retained base64 PNG payloads. */
const CACHE_MAX = 256;
const CACHE_MAX_SIZE = 16 * 1024 * 1024;
const CACHE_MAX_ENTRY_SIZE = 1024 * 1024;

interface MathCacheEntry {
	readonly state: Signal<MathRaster | null | undefined>;
	size: number;
}
/** Reference passed back to `images.rows` on cache hits to keep image refcounts and placeholder ids valid. */
export interface MathImageTouch {
	readonly source: ImageSource;
	readonly request: ImageRequest;
	readonly lines: readonly string[];
}

/** Replay cached image touches against `images`, returning false if any image was evicted or assigned a new id. */
export function replayMathTouches(
	touches: readonly MathImageTouch[] | undefined,
	images: PaintImages | undefined,
): boolean {
	if (!touches || touches.length === 0) return true;
	if (!images) return false;
	for (const touch of touches) {
		const placed = images.rows(touch.source, touch.request);
		if (
			placed.state !== "image" ||
			placed.rows.length !== touch.lines.length ||
			!placed.rows.every((row, i) => row === touch.lines[i])
		) {
			return false;
		}
	}
	return true;
}

export type MathGraphicResult =
	| {
			readonly kind: "ready";
			readonly lines: readonly string[];
			readonly columns: number;
			readonly touch: MathImageTouch;
	  }
	| { readonly kind: "pending" }
	| { readonly kind: "fallback" };

const cache = new LRUCache<string, MathCacheEntry>({
	max: CACHE_MAX,
	maxSize: CACHE_MAX_SIZE,
	maxEntrySize: CACHE_MAX_ENTRY_SIZE,
	sizeCalculation: (entry, key) => key.length + entry.size,
});

const inFlight = new Set<Promise<unknown>>();

function emPx(cellHeightPx: number): number {
	const override = Number.parseFloat(Bun.env.PI_MATH_EM_SCALE ?? "");
	const scale = Number.isFinite(override) && override > 0 ? override : 1;
	return Math.max(1, Math.round(cellHeightPx * scale));
}

function cacheKey(
	latex: string,
	display: boolean,
	color: string,
	maxWidthCells: number,
	em: number,
	cellW: number,
	cellH: number,
): string {
	return `${display ? "d" : "i"}|${color}|${em}|${cellW}x${cellH}|${maxWidthCells}|${latex}`;
}

/**
 * Resolve one LaTeX formula to Kitty placeholder rows via `images`.
 *
 * Checks `images.cellsSupported()` first so MathJax is never loaded on
 * terminals that cannot display Kitty Unicode placeholder cells.
 */
export function resolveMathGraphic(
	latex: string,
	display: boolean,
	maxWidthCells: number,
	color: string,
	images: PaintImages | undefined,
): MathGraphicResult {
	const source = latex.trim();
	if (source.length === 0 || maxWidthCells < 1 || !images || !images.cellsSupported()) {
		return { kind: "fallback" };
	}

	const rawCell = images.cell();
	const cellW = Math.max(1, Math.floor(rawCell.w));
	const cellH = Math.max(1, Math.floor(rawCell.h));
	const em = emPx(cellH);
	const key = cacheKey(source, display, color, maxWidthCells, em, cellW, cellH);

	let entry = cache.get(key);
	if (!entry) {
		const state = signal<MathRaster | null | undefined>(undefined);
		entry = { state, size: 64 };
		cache.set(key, entry);
		const targetEntry = entry;
		const job = rasterizeLatex({
			latex: source,
			display,
			color,
			emPx: em,
			maxWidthPx: maxWidthCells * cellW,
			maxHeightPx: (display ? MAX_DISPLAY_ROWS : 1) * cellH,
		})
			.then(raster => {
				if (raster && key.length + Math.max(64, raster.base64Data.length) > CACHE_MAX_ENTRY_SIZE) {
					// Payload exceeds LRU entry cap: cache a small failure marker instead of evicting and looping.
					targetEntry.state.set(null);
					return;
				}
				if (raster) {
					targetEntry.size = Math.max(64, raster.base64Data.length);
					// Re-insert so LRU size accounting reflects the actual PNG payload.
					if (cache.get(key) === targetEntry) cache.set(key, targetEntry);
				}
				targetEntry.state.set(raster);
			})
			.catch(() => {
				targetEntry.state.set(null);
			});
		inFlight.add(job);
		void job.finally(() => inFlight.delete(job));
	}

	// Reactive read: subscribes the active painter computation to raster completion.
	const raster = entry.state();
	if (raster === undefined) return { kind: "pending" };
	if (raster === null) return { kind: "fallback" };

	const inline = !display;
	if (inline && raster.fitScale < MIN_INLINE_FIT_SCALE) return { kind: "fallback" };

	const scale = raster.deviceScale || 1;
	const columns = Math.min(maxWidthCells, Math.max(1, Math.ceil(raster.widthPx / (cellW * scale))));
	const rows = inline
		? 1
		: Math.max(1, Math.round((columns * cellW * raster.heightPx) / (raster.widthPx * cellH)));

	// Deliberately exclude width from `key` so resizes reuse one Kitty image id.
	const imageSource: ImageSource = {
		key: `math|${display ? "d" : "i"}|${color}|${source}`,
		data: raster.base64Data,
		mime: "image/png",
		widthPx: Math.max(1, Math.round(columns * rawCell.w)),
		heightPx: Math.max(1, Math.round(rows * rawCell.h)),
	};
	const request: ImageRequest = {
		maxColumns: columns,
		maxRows: rows,
		fallback: "",
		cells: true,
		unbudgeted: true,
	};

	const placed = images.rows(imageSource, request);
	if (placed.state === "image") {
		return {
			kind: "ready",
			lines: placed.rows,
			columns: placed.columns,
			touch: { source: imageSource, request, lines: placed.rows },
		};
	}
	if (placed.state === "pending") return { kind: "pending" };
	return { kind: "fallback" };
}

/** Resolves once every in-flight LaTeX rasterization started so far has finished. */
export async function whenMathRasterized(): Promise<void> {
	while (inFlight.size > 0) await Promise.allSettled(inFlight);
}

/** Drop every cached raster entry (settings or theme change). */
export function clearMathGraphicsCache(): void {
	cache.clear();
}
