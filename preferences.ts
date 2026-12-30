import { int } from "@earendil-works/pi-roam/v1";
import { archivePlugin } from "./plugin.ts";

export const DEFAULT_RAIL_ARCHIVE_PREVIEW_LIMIT = 5;
export const MIN_RAIL_ARCHIVE_PREVIEW_LIMIT = 0;
export const MAX_RAIL_ARCHIVE_PREVIEW_LIMIT = 100;

/**
 * Shared localStorage mirror key read by `anw.rail` so changes reflect immediately
 * across same-tab views and tabs, even when `anw.archive` is not yet mounted.
 */
export const RAIL_ARCHIVE_LIMIT_STORAGE_KEY = "anw.rail.archivePreviewLimit";
export const RAIL_ARCHIVE_LIMIT_EVENT = "anw:rail-archive-limit";

/** Personal preference for how many recent archived items appear inline in the side rail. */
export const RailArchivePreviewLimit = archivePlugin.preference<number>("rail-preview-limit", {
	version: 1,
	schema: int({ min: MIN_RAIL_ARCHIVE_PREVIEW_LIMIT, max: MAX_RAIL_ARCHIVE_PREVIEW_LIMIT }),
	default: DEFAULT_RAIL_ARCHIVE_PREVIEW_LIMIT,
});

export function clampRailArchivePreviewLimit(value: unknown): number {
	const num = typeof value === "number" ? value : typeof value === "string" ? Number.parseInt(value, 10) : Number.NaN;
	if (!Number.isFinite(num)) return DEFAULT_RAIL_ARCHIVE_PREVIEW_LIMIT;
	const rounded = Math.trunc(num);
	if (rounded < MIN_RAIL_ARCHIVE_PREVIEW_LIMIT) return MIN_RAIL_ARCHIVE_PREVIEW_LIMIT;
	if (rounded > MAX_RAIL_ARCHIVE_PREVIEW_LIMIT) return MAX_RAIL_ARCHIVE_PREVIEW_LIMIT;
	return rounded;
}

export function mirrorRailArchivePreviewLimit(limit: number): void {
	const clamped = clampRailArchivePreviewLimit(limit);
	try {
		if (typeof localStorage !== "undefined") {
			localStorage.setItem(RAIL_ARCHIVE_LIMIT_STORAGE_KEY, String(clamped));
		}
		if (typeof window !== "undefined") {
			window.dispatchEvent(new CustomEvent(RAIL_ARCHIVE_LIMIT_EVENT, { detail: clamped }));
		}
	} catch {
		// Ignore storage / private-mode restrictions.
	}
}
