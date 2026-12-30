import type { ArchiveCategory, ArchivedItem } from "../contract.ts";

export type ArchiveSortField = "archived" | "created" | "updated" | "viewed" | "name";
export type ArchiveSortDirection = "ascending" | "descending";

export interface ArchiveSortSpec {
	readonly field: ArchiveSortField;
	readonly direction: ArchiveSortDirection;
}

export interface ArchiveFilterSpec {
	readonly query: string;
	readonly parentId: string; // "all" | "__global__" | WorkspaceId
	readonly category: "all" | ArchiveCategory;
}

export interface ArchiveParentOption {
	readonly id: string; // "__global__" | WorkspaceId
	readonly name: string;
	readonly isGlobal: boolean;
	readonly count: number;
}

export const GLOBAL_PARENT_FILTER = "__global__";
export const ALL_PARENTS_FILTER = "all";

export const DEFAULT_ARCHIVE_SORT: ArchiveSortSpec = {
	field: "archived",
	direction: "descending",
};

export const ARCHIVE_SORT_FIELDS: readonly {
	readonly field: ArchiveSortField;
	readonly natural: ArchiveSortDirection;
}[] = [
	{ field: "archived", natural: "descending" },
	{ field: "created", natural: "descending" },
	{ field: "updated", natural: "descending" },
	{ field: "viewed", natural: "descending" },
	{ field: "name", natural: "ascending" },
];

const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * Extracts the 48-bit Unix epoch millisecond timestamp from a UUIDv7 string, or `null` if not UUIDv7.
 */
export function extractUuidV7Ms(id: string): number | null {
	if (!UUID_V7_RE.test(id)) return null;
	const hex = `${id.slice(0, 8)}${id.slice(9, 13)}`;
	const ms = Number.parseInt(hex, 16);
	return Number.isFinite(ms) ? ms : null;
}

/**
 * Returns the effective archived timestamp: `archivedAt` if available and positive,
 * otherwise falling back to `updatedAt`, then `createdAt`, then `null`.
 */
export function effectiveArchivedAt(item: Pick<ArchivedItem, "archivedAt" | "updatedAt" | "createdAt">): number | null {
	if (item.archivedAt !== null && item.archivedAt > 0) return item.archivedAt;
	if (item.updatedAt !== null && item.updatedAt > 0) return item.updatedAt;
	if (item.createdAt !== null && item.createdAt > 0) return item.createdAt;
	return null;
}

/** Toggles direction if clicking the active sort field; otherwise switches to that field's natural direction. */
export function nextArchiveSort(current: ArchiveSortSpec, field: ArchiveSortField): ArchiveSortSpec {
	if (current.field === field) {
		return {
			field,
			direction: current.direction === "ascending" ? "descending" : "ascending",
		};
	}
	const meta = ARCHIVE_SORT_FIELDS.find((entry) => entry.field === field);
	return {
		field,
		direction: meta?.natural ?? "descending",
	};
}

/** Filters archived items by multi-term search query (matching title or parent name), parent place, and kind category. */
export function filterArchivedItems(
	items: readonly ArchivedItem[],
	filter: ArchiveFilterSpec,
	globalLabel = "Global",
): ArchivedItem[] {
	const terms = filter.query
		.trim()
		.toLowerCase()
		.split(/\s+/)
		.filter((term) => term.length > 0);

	return items.filter((item) => {
		if (filter.category !== "all" && item.category !== filter.category) return false;

		if (filter.parentId !== ALL_PARENTS_FILTER) {
			if (filter.parentId === GLOBAL_PARENT_FILTER) {
				if (item.parentName !== null) return false;
			} else if (item.parentId !== filter.parentId) {
				return false;
			}
		}

		if (terms.length > 0) {
			const haystack = `${item.name} ${item.parentName ?? globalLabel}`.toLowerCase();
			for (const term of terms) {
				if (!haystack.includes(term)) return false;
			}
		}

		return true;
	});
}

function compareNullableNumbers(a: number | null, b: number | null, direction: ArchiveSortDirection): number {
	const aPresent = a !== null && Number.isFinite(a);
	const bPresent = b !== null && Number.isFinite(b);
	if (aPresent && !bPresent) return -1;
	if (!aPresent && bPresent) return 1;
	if (!aPresent && !bPresent) return 0;
	const diff = (a as number) - (b as number);
	if (diff === 0) return 0;
	return direction === "ascending" ? diff : -diff;
}

/** Sorts archived items deterministically, keeping null timestamps at the end regardless of direction. */
export function sortArchivedItems(items: readonly ArchivedItem[], sort: ArchiveSortSpec): ArchivedItem[] {
	return [...items].sort((a, b) => {
		let primary = 0;
		switch (sort.field) {
			case "archived":
				primary = compareNullableNumbers(effectiveArchivedAt(a), effectiveArchivedAt(b), sort.direction);
				break;
			case "created":
				primary = compareNullableNumbers(a.createdAt, b.createdAt, sort.direction);
				break;
			case "updated":
				primary = compareNullableNumbers(a.updatedAt, b.updatedAt, sort.direction);
				break;
			case "viewed":
				primary = compareNullableNumbers(a.lastViewedAt, b.lastViewedAt, sort.direction);
				break;
			case "name": {
				const cmp = nameCollator.compare(a.name, b.name);
				primary = sort.direction === "ascending" ? cmp : -cmp;
				break;
			}
		}
		if (primary !== 0) return primary;

		// Deterministic tie-breakers: most recently archived/updated, then name, then id.
		const archivedTie = compareNullableNumbers(effectiveArchivedAt(a), effectiveArchivedAt(b), "descending");
		if (archivedTie !== 0) return archivedTie;

		const nameTie = nameCollator.compare(a.name, b.name);
		if (nameTie !== 0) return nameTie;

		return a.id.localeCompare(b.id);
	});
}

/** Builds distinct parent place filter options sorted by item count desc, then name asc. */
export function buildParentOptions(items: readonly ArchivedItem[], globalLabel = "Global"): ArchiveParentOption[] {
	const counts = new Map<string, { name: string; isGlobal: boolean; count: number }>();
	for (const item of items) {
		const isGlobal = item.parentName === null;
		const key = isGlobal ? GLOBAL_PARENT_FILTER : item.parentId;
		const existing = counts.get(key);
		if (existing) {
			existing.count += 1;
		} else {
			counts.set(key, {
				name: item.parentName ?? globalLabel,
				isGlobal,
				count: 1,
			});
		}
	}
	return [...counts.entries()]
		.map(([id, entry]) => ({ id, ...entry }))
		.sort((a, b) => {
			if (b.count !== a.count) return b.count - a.count;
			if (a.isGlobal !== b.isGlobal) return a.isGlobal ? -1 : 1;
			return nameCollator.compare(a.name, b.name);
		});
}
