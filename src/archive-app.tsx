import type { Context, KindName, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ArchiveIcon,
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	ChatBubbleIcon,
	CheckIcon,
	CloseIcon,
	ConfirmSheet,
	DeleteIcon,
	ErrorLine,
	FolderIcon,
	OpenInNewIcon,
	RefreshIcon,
	SearchIcon,
	UnarchiveIcon,
	useAction,
	useHost,
	useKindIcon,
	useLinks,
	useMessages,
	useNames,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ArchiveCategory, type ArchivedItem, ArchiveService, type ArchiveSnapshot } from "../contract.ts";
import { messages } from "../messages.ts";
import {
	clampRailArchivePreviewLimit,
	MAX_RAIL_ARCHIVE_PREVIEW_LIMIT,
	MIN_RAIL_ARCHIVE_PREVIEW_LIMIT,
	mirrorRailArchivePreviewLimit,
	RailArchivePreviewLimit,
} from "../preferences.ts";
import {
	ALL_PARENTS_FILTER,
	ARCHIVE_SORT_FIELDS,
	type ArchiveSortField,
	type ArchiveSortSpec,
	buildParentOptions,
	DEFAULT_ARCHIVE_SORT,
	effectiveArchivedAt,
	filterArchivedItems,
	nextArchiveSort,
	sortArchivedItems,
} from "./archive-model.ts";
import "./archive.css";

const INFO_READ = ["info"] as const;

type MoveCapability = {
	readonly archiveWorkspace: (
		input: { readonly workspace: WorkspaceId; readonly archived: boolean },
		ctx: Context,
	) => Promise<unknown>;
	readonly removeWorkspace: (input: { readonly workspace: WorkspaceId }, ctx: Context) => Promise<unknown>;
};

type LoadState =
	| { readonly status: "loading" }
	| { readonly status: "error"; readonly message: string }
	| { readonly status: "ready"; readonly snapshot: ArchiveSnapshot; readonly refreshing: boolean };

function formatRelativeTime(epochMs: number | null, nowMs: number): string | null {
	if (epochMs === null || !Number.isFinite(epochMs) || epochMs <= 0) return null;
	const diffSec = Math.round((nowMs - epochMs) / 1000);
	if (diffSec < 45) return "just now";
	const diffMin = Math.round(diffSec / 60);
	if (diffMin < 60) return `${diffMin}m ago`;
	const diffHours = Math.round(diffMin / 60);
	if (diffHours < 24) return `${diffHours}h ago`;
	const diffDays = Math.round(diffHours / 24);
	if (diffDays < 30) return `${diffDays}d ago`;
	const diffMonths = Math.round(diffDays / 30);
	if (diffMonths < 12) return `${diffMonths}mo ago`;
	const diffYears = Math.round(diffDays / 365);
	return `${diffYears}y ago`;
}

function formatAbsoluteTime(epochMs: number | null): string | undefined {
	if (epochMs === null || !Number.isFinite(epochMs) || epochMs <= 0) return undefined;
	try {
		return new Date(epochMs).toLocaleString(undefined, {
			dateStyle: "medium",
			timeStyle: "short",
		});
	} catch {
		return undefined;
	}
}

/**
 * Holds a single parent workspace once and reports its `can.move` capability up to the page.
 * Avoids opening N duplicate workspace holds when N archived items share the same parent.
 */
const ParentMoveBridge = memo(function ParentMoveBridge({
	parentId,
	onReport,
}: {
	readonly parentId: WorkspaceId;
	readonly onReport: (parentId: string, move: MoveCapability | undefined) => void;
}) {
	const place = useWorkspace(parentId, INFO_READ);
	const move = place.kind === "ready" ? (place.held.can.move as MoveCapability | undefined) : undefined;

	useEffect(() => {
		onReport(parentId, move);
		return () => onReport(parentId, undefined);
	}, [parentId, move, onReport]);

	return null;
});

function sortLabelKey(field: ArchiveSortField) {
	switch (field) {
		case "archived":
			return "sortArchived" as const;
		case "created":
			return "sortCreated" as const;
		case "updated":
			return "sortUpdated" as const;
		case "viewed":
			return "sortViewed" as const;
		case "name":
			return "sortName" as const;
	}
}

export function ArchiveAppView() {
	const host = useHost();
	const links = useLinks();
	const { t } = useMessages(messages);
	const fetchAction = useAction();
	const bulkAction = useAction();
	const limitAction = useAction();
	const { run: runFetch } = fetchAction;
	const { run: runBulk, pending: bulkPending } = bulkAction;
	const { run: runLimit } = limitAction;
	const mountedRef = useRef(true);
	const tRef = useRef(t);
	tRef.current = t;

	const [loadState, setLoadState] = useState<LoadState>({ status: "loading" });
	const [query, setQuery] = useState("");
	const [parentFilter, setParentFilter] = useState<string>(ALL_PARENTS_FILTER);
	const [categoryFilter, setCategoryFilter] = useState<"all" | ArchiveCategory>("all");
	const [sort, setSort] = useState<ArchiveSortSpec>(DEFAULT_ARCHIVE_SORT);
	const [selectMode, setSelectMode] = useState(false);
	const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
	const [pendingDeleteItem, setPendingDeleteItem] = useState<ArchivedItem | null>(null);
	const [pendingBulkDelete, setPendingBulkDelete] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());

	const [railLimit, setRailLimit] = usePreference(RailArchivePreviewLimit);
	const [railLimitDraft, setRailLimitDraft] = useState(String(railLimit));

	// Map of parentId -> MoveCapability, updated by one ParentMoveBridge per unique parent.
	const [parentMoves, setParentMoves] = useState<ReadonlyMap<string, MoveCapability>>(() => new Map());

	const reportParentMove = useCallback((parentId: string, move: MoveCapability | undefined) => {
		setParentMoves((prev) => {
			const existing = prev.get(parentId);
			if (existing === move) return prev;
			const next = new Map(prev);
			if (move) {
				next.set(parentId, move);
			} else {
				next.delete(parentId);
			}
			return next;
		});
	}, []);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	useEffect(() => {
		setRailLimitDraft(String(railLimit));
		mirrorRailArchivePreviewLimit(railLimit);
	}, [railLimit]);

	const commitRailLimit = useCallback(
		(raw: number) => {
			const clamped = clampRailArchivePreviewLimit(raw);
			setRailLimitDraft(String(clamped));
			mirrorRailArchivePreviewLimit(clamped);
			void runLimit((ctx) => setRailLimit(clamped, ctx));
		},
		[runLimit, setRailLimit],
	);

	const loadSnapshot = useCallback(
		async (forceRefresh: boolean) => {
			setLoadState((prev) => (prev.status === "ready" ? { ...prev, refreshing: true } : { status: "loading" }));
			try {
				const result = await runFetch((ctx) =>
					host.root(async (root) => {
						const service = await root.get(ArchiveService, {});
						return await service.list({ forceRefresh }, root);
					}, ctx),
				);
				if (!mountedRef.current || result === undefined) return;
				if (result.kind === "done") {
					setLoadState({ status: "ready", snapshot: result.value, refreshing: false });
				} else if (result.kind === "failed") {
					setLoadState((prev) =>
						prev.status === "ready"
							? { ...prev, refreshing: false }
							: { status: "error", message: result.error || tRef.current("loadFailed") },
					);
				} else {
					setLoadState((prev) => (prev.status === "ready" ? { ...prev, refreshing: false } : prev));
				}
			} catch (err) {
				if (!mountedRef.current) return;
				const msg = err instanceof Error ? err.message : tRef.current("loadFailed");
				setLoadState((prev) =>
					prev.status === "ready" ? { ...prev, refreshing: false } : { status: "error", message: msg },
				);
			}
		},
		[host, runFetch],
	);

	useEffect(() => {
		void loadSnapshot(false);
	}, [loadSnapshot]);

	const items = loadState.status === "ready" ? loadState.snapshot.items : [];

	const uniqueParentIds = useMemo(() => {
		const seen = new Set<WorkspaceId>();
		for (const item of items) {
			if (item.parentId) seen.add(item.parentId as WorkspaceId);
		}
		return [...seen];
	}, [items]);

	const globalLabel = t("globalPlace");
	const parentOptions = useMemo(() => buildParentOptions(items, globalLabel), [items, globalLabel]);

	// Reset parent filter if the selected parent no longer has any archived items.
	useEffect(() => {
		if (parentFilter === ALL_PARENTS_FILTER) return;
		if (!parentOptions.some((opt) => opt.id === parentFilter)) {
			setParentFilter(ALL_PARENTS_FILTER);
		}
	}, [parentFilter, parentOptions]);

	const visibleItems = useMemo(() => {
		const filtered = filterArchivedItems(
			items,
			{ query, parentId: parentFilter, category: categoryFilter },
			globalLabel,
		);
		return sortArchivedItems(filtered, sort);
	}, [items, query, parentFilter, categoryFilter, globalLabel, sort]);

	const isFiltered = query.trim().length > 0 || parentFilter !== ALL_PARENTS_FILTER || categoryFilter !== "all";

	// Keep selection scoped to existing items.
	useEffect(() => {
		if (selectedIds.size === 0) return;
		const present = new Set(items.map((item) => item.id));
		let changed = false;
		const next = new Set<string>();
		for (const id of selectedIds) {
			if (present.has(id)) {
				next.add(id);
			} else {
				changed = true;
			}
		}
		if (changed) setSelectedIds(next);
	}, [items, selectedIds]);

	const optimisticallyRemove = useCallback((removedIds: ReadonlySet<string>) => {
		setLoadState((prev) => {
			if (prev.status !== "ready") return prev;
			return {
				...prev,
				snapshot: {
					...prev.snapshot,
					items: prev.snapshot.items.filter((item) => !removedIds.has(item.id)),
				},
			};
		});
		setSelectedIds((prev) => {
			if (prev.size === 0) return prev;
			const next = new Set(prev);
			for (const id of removedIds) next.delete(id);
			return next;
		});
	}, []);

	const markBusy = useCallback((id: string, busy: boolean) => {
		setBusyIds((prev) => {
			const next = new Set(prev);
			if (busy) next.add(id);
			else next.delete(id);
			return next;
		});
	}, []);

	const handleRestore = useCallback(
		async (item: ArchivedItem, openAfter: boolean) => {
			const move = parentMoves.get(item.parentId);
			if (!move) return;
			setActionError(null);
			markBusy(item.id, true);
			try {
				const result = await runBulk(async (ctx) => {
					await move.archiveWorkspace({ workspace: item.id as WorkspaceId, archived: false }, ctx);
				});
				if (!mountedRef.current) return;
				if (result.kind === "done") {
					optimisticallyRemove(new Set([item.id]));
					if (openAfter) {
						links.open({ kind: "workspace", workspace: item.id as WorkspaceId });
					} else {
						void loadSnapshot(true);
					}
				} else if (result.kind === "failed") {
					setActionError(result.error);
				}
			} finally {
				if (mountedRef.current) markBusy(item.id, false);
			}
		},
		[links, loadSnapshot, markBusy, optimisticallyRemove, parentMoves, runBulk],
	);

	const handleConfirmDeleteSingle = useCallback(
		async (ctx: Context) => {
			const item = pendingDeleteItem;
			if (!item) return;
			const move = parentMoves.get(item.parentId);
			if (!move) return;
			setActionError(null);
			markBusy(item.id, true);
			try {
				await move.removeWorkspace({ workspace: item.id as WorkspaceId }, ctx);
				if (!mountedRef.current) return;
				optimisticallyRemove(new Set([item.id]));
				void loadSnapshot(true);
			} finally {
				if (mountedRef.current) markBusy(item.id, false);
			}
		},
		[loadSnapshot, markBusy, optimisticallyRemove, parentMoves, pendingDeleteItem],
	);

	const selectableVisible = useMemo(
		() => visibleItems.filter((item) => parentMoves.has(item.parentId)),
		[visibleItems, parentMoves],
	);

	const selectedItems = useMemo(
		() => items.filter((item) => selectedIds.has(item.id) && parentMoves.has(item.parentId)),
		[items, selectedIds, parentMoves],
	);

	const toggleSelected = useCallback((id: string) => {
		setSelectedIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	}, []);

	const allVisibleSelected =
		selectableVisible.length > 0 && selectableVisible.every((item) => selectedIds.has(item.id));

	const toggleSelectAllVisible = useCallback(() => {
		if (allVisibleSelected) {
			setSelectedIds(new Set());
		} else {
			setSelectedIds(new Set(selectableVisible.map((item) => item.id)));
		}
	}, [allVisibleSelected, selectableVisible]);

	const handleBulkRestore = useCallback(async () => {
		if (selectedItems.length === 0) return;
		setActionError(null);
		const succeeded = new Set<string>();
		let failed = 0;

		await runBulk(async (ctx) => {
			for (const item of selectedItems) {
				const move = parentMoves.get(item.parentId);
				if (!move) {
					failed += 1;
					continue;
				}
				try {
					await move.archiveWorkspace({ workspace: item.id as WorkspaceId, archived: false }, ctx);
					succeeded.add(item.id);
				} catch {
					failed += 1;
				}
			}
		});

		if (!mountedRef.current) return;
		if (succeeded.size > 0) {
			optimisticallyRemove(succeeded);
			void loadSnapshot(true);
		}
		if (failed > 0) {
			setActionError(t("actionPartialFailure", failed));
		}
	}, [loadSnapshot, optimisticallyRemove, parentMoves, runBulk, selectedItems, t]);

	const handleConfirmBulkDelete = useCallback(
		async (ctx: Context) => {
			if (selectedItems.length === 0) return;
			setActionError(null);
			const succeeded = new Set<string>();
			let failed = 0;

			for (const item of selectedItems) {
				const move = parentMoves.get(item.parentId);
				if (!move) {
					failed += 1;
					continue;
				}
				try {
					await move.removeWorkspace({ workspace: item.id as WorkspaceId }, ctx);
					succeeded.add(item.id);
				} catch {
					failed += 1;
				}
			}

			if (!mountedRef.current) return;
			if (succeeded.size > 0) {
				optimisticallyRemove(succeeded);
				void loadSnapshot(true);
			}
			if (failed > 0) {
				setActionError(t("actionPartialFailure", failed));
			}
		},
		[loadSnapshot, optimisticallyRemove, parentMoves, selectedItems, t],
	);

	const resetFilters = useCallback(() => {
		setQuery("");
		setParentFilter(ALL_PARENTS_FILTER);
		setCategoryFilter("all");
	}, []);

	const nowMs = loadState.status === "ready" ? loadState.snapshot.generatedAt : Date.now();
	const isRefreshing = loadState.status === "ready" && loadState.refreshing;
	const subtitle =
		loadState.status === "ready"
			? isFiltered
				? t("subtitleFiltered", visibleItems.length, items.length)
				: t("subtitleTotal", items.length)
			: t("loading");

	return (
		<div className="anw-archive" data-anw-archive="">
			{uniqueParentIds.map((parentId) => (
				<ParentMoveBridge key={parentId} onReport={reportParentMove} parentId={parentId} />
			))}

			<div className="anw-archive__inner">
				<header className="anw-archive__header">
					<div className="anw-archive__title-group">
						<h1 className="anw-archive__title">{t("app")}</h1>
						<p className="anw-archive__meta">{subtitle}</p>
					</div>

					<div className="anw-archive__header-actions">
						<label className="anw-archive__limit-pill" title={t("railLimitSettingHelp")}>
							<span className="anw-archive__limit-label">{t("railLimitLabel")}</span>
							<input
								aria-label={t("railLimitSettingTitle")}
								className="anw-archive__limit-input"
								max={MAX_RAIL_ARCHIVE_PREVIEW_LIMIT}
								min={MIN_RAIL_ARCHIVE_PREVIEW_LIMIT}
								onBlur={() => commitRailLimit(Number.parseInt(railLimitDraft, 10))}
								onChange={(event) => {
									const raw = event.target.value;
									setRailLimitDraft(raw);
									if (raw.trim() !== "") {
										const parsed = Number.parseInt(raw, 10);
										if (Number.isFinite(parsed)) {
											commitRailLimit(parsed);
										}
									}
								}}
								type="number"
								value={railLimitDraft}
							/>
						</label>

						<button
							aria-pressed={selectMode}
							className="anw-archive__btn"
							data-active={selectMode ? "true" : "false"}
							disabled={items.length === 0}
							onClick={() => {
								setSelectMode((prev) => {
									if (prev) setSelectedIds(new Set());
									return !prev;
								});
							}}
							type="button"
						>
							<CheckIcon />
							<span>{selectMode ? t("doneSelecting") : t("selectMode")}</span>
						</button>

						<button
							aria-busy={isRefreshing}
							className="anw-archive__btn anw-archive__btn--refresh"
							data-spinning={isRefreshing ? "true" : "false"}
							disabled={loadState.status === "loading" || isRefreshing}
							onClick={() => void loadSnapshot(true)}
							type="button"
						>
							<RefreshIcon />
							<span>{t("refresh")}</span>
						</button>
					</div>
				</header>

				<section aria-label={t("searchPlaceholder")} className="anw-archive__toolbar">
					<div className="anw-archive__toolbar-row">
						<div className="anw-archive__search">
							<span aria-hidden="true" className="anw-archive__search-icon">
								<SearchIcon />
							</span>
							<input
								aria-label={t("searchPlaceholder")}
								className="anw-archive__search-input"
								onChange={(event) => setQuery(event.target.value)}
								placeholder={t("searchPlaceholder")}
								type="search"
								value={query}
							/>
							{query.length > 0 ? (
								<button
									aria-label={t("clearSearch")}
									className="anw-archive__search-clear"
									onClick={() => setQuery("")}
									type="button"
								>
									<CloseIcon />
								</button>
							) : null}
						</div>

						<div className="anw-archive__filters">
							<fieldset aria-label={t("filterKindLabel")} className="anw-archive__segmented">
								{(
									[
										{ value: "all", label: t("kindAll") },
										{ value: "session", label: t("kindSessions") },
										{ value: "place", label: t("kindPlaces") },
									] as const
								).map((opt) => (
									<button
										key={opt.value}
										className="anw-archive__seg-btn"
										data-active={categoryFilter === opt.value ? "true" : "false"}
										onClick={() => setCategoryFilter(opt.value)}
										type="button"
									>
										{opt.label}
									</button>
								))}
							</fieldset>

							<select
								aria-label={t("filterPlaceLabel")}
								className="anw-archive__select"
								onChange={(event) => setParentFilter(event.target.value)}
								value={parentFilter}
							>
								<option value={ALL_PARENTS_FILTER}>{t("allPlaces")}</option>
								{parentOptions.map((opt) => (
									<option key={opt.id} value={opt.id}>
										{opt.name} ({opt.count})
									</option>
								))}
							</select>
						</div>
					</div>

					<div className="anw-archive__sort-row">
						<span className="anw-archive__sort-label">{t("sortByLabel")}</span>
						<fieldset className="anw-archive__sort-pills" aria-label={t("sortByLabel")}>
							{ARCHIVE_SORT_FIELDS.map(({ field }) => {
								const active = sort.field === field;
								return (
									<button
										key={field}
										aria-pressed={active}
										className="anw-archive__sort-pill"
										data-active={active ? "true" : "false"}
										onClick={() => setSort((prev) => nextArchiveSort(prev, field))}
										type="button"
									>
										<span>{t(sortLabelKey(field))}</span>
										{active ? (
											<span aria-hidden="true" className="anw-archive__sort-arrow">
												{sort.direction === "ascending" ? <ArrowUpwardIcon /> : <ArrowDownwardIcon />}
											</span>
										) : null}
									</button>
								);
							})}
						</fieldset>
					</div>
				</section>

				{selectMode ? (
					<div className="anw-archive__bulk-bar" data-anw-archive-bulk="">
						<div className="anw-archive__bulk-left">
							<button
								className="anw-archive__btn anw-archive__btn--subtle"
								onClick={toggleSelectAllVisible}
								type="button"
							>
								{allVisibleSelected ? t("deselectAll") : t("selectAll")}
							</button>
							<span className="anw-archive__bulk-count">{t("selectedCount", selectedItems.length)}</span>
						</div>
						<div className="anw-archive__bulk-actions">
							<button
								className="anw-archive__btn"
								disabled={selectedItems.length === 0 || bulkPending}
								onClick={() => void handleBulkRestore()}
								type="button"
							>
								<UnarchiveIcon />
								<span>{t("restoreSelected", selectedItems.length)}</span>
							</button>
							<button
								className="anw-archive__btn anw-archive__btn--danger"
								disabled={selectedItems.length === 0 || bulkPending}
								onClick={() => setPendingBulkDelete(true)}
								type="button"
							>
								<DeleteIcon />
								<span>{t("deleteSelected", selectedItems.length)}</span>
							</button>
						</div>
					</div>
				) : null}

				{actionError ? (
					<div className="anw-archive__banner-error">
						<ErrorLine text={actionError} />
					</div>
				) : null}

				{loadState.status === "loading" ? (
					<div className="anw-archive__empty">
						<p className="anw-archive__empty-body">{t("loading")}</p>
					</div>
				) : loadState.status === "error" ? (
					<div className="anw-archive__empty">
						<p className="anw-archive__empty-title">{t("loadFailed")}</p>
						<p className="anw-archive__empty-body">{loadState.message}</p>
						<button className="anw-archive__btn" onClick={() => void loadSnapshot(true)} type="button">
							{t("retry")}
						</button>
					</div>
				) : items.length === 0 ? (
					<div className="anw-archive__empty">
						<span aria-hidden="true" className="anw-archive__empty-icon">
							<ArchiveIcon />
						</span>
						<p className="anw-archive__empty-title">{t("emptyArchiveTitle")}</p>
						<p className="anw-archive__empty-body">{t("emptyArchiveBody")}</p>
					</div>
				) : visibleItems.length === 0 ? (
					<div className="anw-archive__empty">
						<p className="anw-archive__empty-title">{t("emptyFilterTitle")}</p>
						<p className="anw-archive__empty-body">{t("emptyFilterBody")}</p>
						<button className="anw-archive__btn" onClick={resetFilters} type="button">
							{t("resetFilters")}
						</button>
					</div>
				) : (
					<ul className="anw-archive__list" data-anw-archive-list="">
						{visibleItems.map((item) => (
							<ArchiveItemRow
								busy={busyIds.has(item.id) || bulkPending}
								canManage={parentMoves.has(item.parentId)}
								item={item}
								key={item.id}
								nowMs={nowMs}
								onDelete={() => setPendingDeleteItem(item)}
								onRestore={() => void handleRestore(item, false)}
								onRestoreAndOpen={() => void handleRestore(item, true)}
								onToggleSelect={() => toggleSelected(item.id)}
								selected={selectedIds.has(item.id)}
								selectMode={selectMode}
								sortField={sort.field}
							/>
						))}
					</ul>
				)}
			</div>

			{pendingDeleteItem ? (
				<ConfirmSheet
					act={t("deleteConfirm")}
					onClose={() => setPendingDeleteItem(null)}
					onConfirm={handleConfirmDeleteSingle}
					text={t("deleteWarning")}
					title={t("deleteTitle", pendingDeleteItem.name)}
				/>
			) : null}

			{pendingBulkDelete ? (
				<ConfirmSheet
					act={t("deleteConfirm")}
					onClose={() => setPendingBulkDelete(false)}
					onConfirm={handleConfirmBulkDelete}
					text={t("deleteBulkWarning", selectedItems.length)}
					title={t("deleteBulkTitle", selectedItems.length)}
				/>
			) : null}
		</div>
	);
}

const ArchiveItemRow = memo(function ArchiveItemRow({
	item,
	nowMs,
	sortField,
	selectMode,
	selected,
	canManage,
	busy,
	onToggleSelect,
	onRestore,
	onRestoreAndOpen,
	onDelete,
}: {
	readonly item: ArchivedItem;
	readonly nowMs: number;
	readonly sortField: ArchiveSortField;
	readonly selectMode: boolean;
	readonly selected: boolean;
	readonly canManage: boolean;
	readonly busy: boolean;
	readonly onToggleSelect: () => void;
	readonly onRestore: () => void;
	readonly onRestoreAndOpen: () => void;
	readonly onDelete: () => void;
}) {
	const { t } = useMessages(messages);
	const iconOf = useKindIcon();
	const names = useNames();

	const KindIcon = iconOf(item.rawKind as KindName) ?? (item.category === "session" ? ChatBubbleIcon : FolderIcon);
	const kindLabel = names.kind(item.rawKind as KindName);
	const placeLabel = item.parentName ?? t("globalPlace");

	const archivedTs = effectiveArchivedAt(item);
	const archivedRel = formatRelativeTime(archivedTs, nowMs) ?? t("unknownDate");
	const updatedRel = formatRelativeTime(item.updatedAt, nowMs);
	const createdRel = formatRelativeTime(item.createdAt, nowMs);
	const viewedRel = formatRelativeTime(item.lastViewedAt, nowMs);

	return (
		<li className="anw-archive__row" data-selected={selected ? "true" : "false"}>
			<div className="anw-archive__row-main">
				{selectMode ? (
					<input
						aria-label={item.name}
						checked={selected}
						className="anw-archive__checkbox"
						disabled={!canManage || busy}
						onChange={onToggleSelect}
						type="checkbox"
					/>
				) : null}

				<span aria-hidden="true" className="anw-archive__row-icon">
					<KindIcon />
				</span>

				<div className="anw-archive__row-body">
					<div className="anw-archive__row-head">
						<span className="anw-archive__row-name">{item.name}</span>
						<span className="anw-archive__pill">{placeLabel}</span>
						{item.category === "place" ? (
							<span className="anw-archive__pill anw-archive__pill--kind">{kindLabel}</span>
						) : null}
					</div>

					<div className="anw-archive__row-meta">
						<span
							className="anw-archive__meta-item"
							data-emphasis={sortField === "archived" ? "true" : "false"}
							title={formatAbsoluteTime(archivedTs)}
						>
							{t("metaArchived")} {archivedRel}
						</span>
						{updatedRel ? (
							<span
								className="anw-archive__meta-item"
								data-emphasis={sortField === "updated" ? "true" : "false"}
								title={formatAbsoluteTime(item.updatedAt)}
							>
								{t("metaUpdated")} {updatedRel}
							</span>
						) : null}
						{createdRel ? (
							<span
								className="anw-archive__meta-item"
								data-emphasis={sortField === "created" ? "true" : "false"}
								title={formatAbsoluteTime(item.createdAt)}
							>
								{t("metaCreated")} {createdRel}
							</span>
						) : null}
						<span
							className="anw-archive__meta-item"
							data-emphasis={sortField === "viewed" ? "true" : "false"}
							title={formatAbsoluteTime(item.lastViewedAt)}
						>
							{viewedRel ? `${t("metaViewed")} ${viewedRel}` : t("neverViewed")}
						</span>
					</div>
				</div>
			</div>

			{!selectMode ? (
				<div className="anw-archive__row-actions">
					{canManage ? (
						<>
							<button
								className="anw-archive__row-btn"
								disabled={busy}
								onClick={onRestore}
								title={t("restore")}
								type="button"
							>
								<UnarchiveIcon />
								<span>{t("restore")}</span>
							</button>
							<button
								className="anw-archive__row-btn anw-archive__row-btn--primary"
								disabled={busy}
								onClick={onRestoreAndOpen}
								title={t("restoreAndOpen")}
								type="button"
							>
								<OpenInNewIcon />
								<span>{t("restoreAndOpen")}</span>
							</button>
							<button
								aria-label={`${t("delete")} ${item.name}`}
								className="anw-archive__row-btn anw-archive__row-btn--danger"
								disabled={busy}
								onClick={onDelete}
								title={t("delete")}
								type="button"
							>
								<DeleteIcon />
							</button>
						</>
					) : (
						<span className="anw-archive__no-perm">{t("noPermission")}</span>
					)}
				</div>
			) : null}
		</li>
	);
});
