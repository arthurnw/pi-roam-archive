import { stat } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ArchiveCategory, ArchivedItem, ArchiveSnapshot } from "../contract.ts";
import { extractUuidV7Ms } from "./archive-model.ts";

const ROOT_KIND = "pi.things.pi";
const SESSION_KIND = "pi.sessions.session";
const READ_AT_MARK = "pi.sessions.read-at";

interface RawWorkspaceRow {
	readonly workspace: string;
	readonly kind: string;
	readonly name: string;
	readonly parent: string;
	readonly pathText: string;
	readonly private: number;
	readonly madeAt: number;
	readonly touchedAt: number;
	readonly archivedAt: number;
	readonly archived: number;
}

interface ParsedArchiveDb {
	readonly rootId: string | null;
	readonly workspaces: ReadonlyMap<string, RawWorkspaceRow>;
	readonly owners: ReadonlySet<string>;
	readonly rolesByWorkspace: ReadonlyMap<string, ReadonlySet<string>>;
	readonly groupsByPerson: ReadonlyMap<string, ReadonlySet<string>>;
	readonly readAtByPerson: ReadonlyMap<string, ReadonlyMap<string, number>>;
}

function emptyParsedDb(): ParsedArchiveDb {
	return {
		rootId: null,
		workspaces: new Map(),
		owners: new Set(),
		rolesByWorkspace: new Map(),
		groupsByPerson: new Map(),
		readAtByPerson: new Map(),
	};
}

function parseReadAtValue(raw: string): number | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	try {
		const parsed: unknown = JSON.parse(trimmed);
		if (typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0) {
			return parsed;
		}
		if (typeof parsed === "string") {
			const asNum = Number(parsed);
			if (Number.isFinite(asNum) && asNum > 0) return asNum;
		}
	} catch {
		const asNum = Number(trimmed);
		if (Number.isFinite(asNum) && asNum > 0) return asNum;
	}
	return null;
}

/** Reads workspaces, per-person read marks, and role metadata read-only from `server/store.sqlite`. */
export function readArchiveDb(serverDbPath: string): ParsedArchiveDb {
	const workspaces = new Map<string, RawWorkspaceRow>();
	const owners = new Set<string>();
	const rolesByWorkspace = new Map<string, Set<string>>();
	const groupsByPerson = new Map<string, Set<string>>();
	const readAtByPerson = new Map<string, Map<string, number>>();
	let rootId: string | null = null;

	let db: DatabaseSync | undefined;
	try {
		db = new DatabaseSync(serverDbPath, { readOnly: true });

		// 1. Workspaces (with graceful fallback for older schemas).
		try {
			const rows = db
				.prepare(
					`SELECT workspace, kind, name, parent, pathText, private, madeAt, touchedAt, archivedAt, archived
					 FROM "pi.things.store:pi.things.workspaces"`,
				)
				.all() as unknown as RawWorkspaceRow[];
			for (const row of rows) {
				workspaces.set(row.workspace, row);
				if (row.kind === ROOT_KIND) rootId = row.workspace;
			}
		} catch {
			try {
				const rows = db
					.prepare(
						`SELECT workspace, kind, name, parent, pathText, archived
						 FROM "pi.things.store:pi.things.workspaces"`,
					)
					.all() as Array<{
					workspace: string;
					kind: string;
					name: string;
					parent: string;
					pathText: string;
					archived: number;
				}>;
				for (const row of rows) {
					workspaces.set(row.workspace, {
						...row,
						private: 0,
						madeAt: 0,
						touchedAt: 0,
						archivedAt: 0,
					});
					if (row.kind === ROOT_KIND) rootId = row.workspace;
				}
			} catch {
				// Workspaces table absent.
			}
		}

		// 2. Per-person last-viewed marks (`pi.sessions.read-at`).
		try {
			const markRows = db
				.prepare(
					`SELECT person, row, value
					 FROM "pi.things.store:pi.things.marks"
					 WHERE mark = ?`,
				)
				.all(READ_AT_MARK) as Array<{ person: string; row: string; value: string }>;
			for (const m of markRows) {
				const ts = parseReadAtValue(m.value);
				if (ts === null) continue;
				let byRow = readAtByPerson.get(m.person);
				if (!byRow) {
					byRow = new Map();
					readAtByPerson.set(m.person, byRow);
				}
				const prev = byRow.get(m.row);
				if (prev === undefined || ts > prev) {
					byRow.set(m.row, ts);
				}
			}
		} catch {
			// Marks table absent.
		}

		// 3. Pi owner(s).
		try {
			const ownerRows = db.prepare(`SELECT person FROM "pi.things.store:pi.things.owner"`).all() as Array<{
				person: string;
			}>;
			for (const o of ownerRows) {
				if (o.person) owners.add(o.person);
			}
		} catch {
			// Owner table absent.
		}

		// 4. Roles and group memberships for non-owner access filtering.
		try {
			const roleRows = db
				.prepare(`SELECT at, partyKey, role FROM "pi.things.store:pi.things.roles"`)
				.all() as Array<{ at: string; partyKey: string; role: string }>;
			for (const r of roleRows) {
				if (!r.at || !r.partyKey || !r.role) continue;
				let set = rolesByWorkspace.get(r.at);
				if (!set) {
					set = new Set();
					rolesByWorkspace.set(r.at, set);
				}
				set.add(r.partyKey);
			}
		} catch {
			// Roles table absent.
		}

		try {
			const memberRows = db
				.prepare(`SELECT "group" AS grp, person FROM "pi.things.store:pi.things.group-members"`)
				.all() as Array<{ grp: string; person: string }>;
			for (const gm of memberRows) {
				if (!gm.grp || !gm.person) continue;
				let set = groupsByPerson.get(gm.person);
				if (!set) {
					set = new Set();
					groupsByPerson.set(gm.person, set);
				}
				set.add(gm.grp);
			}
		} catch {
			// Group-members table absent.
		}
	} catch {
		return emptyParsedDb();
	} finally {
		db?.close();
	}

	return {
		rootId,
		workspaces,
		owners,
		rolesByWorkspace,
		groupsByPerson,
		readAtByPerson,
	};
}

function isRowArchived(ws: RawWorkspaceRow): boolean {
	return ws.archived !== 0 || ws.archivedAt > 0;
}

function canPersonSeeWorkspace(ws: RawWorkspaceRow, personId: string, db: ParsedArchiveDb): boolean {
	if (db.owners.has(personId)) return true;

	const partyKeys = new Set<string>([`person/${personId}`, "everyone"]);
	const groups = db.groupsByPerson.get(personId);
	if (groups) {
		for (const g of groups) {
			partyKeys.add(`group/${g}`);
		}
	}

	let current: RawWorkspaceRow | undefined = ws;
	const visited = new Set<string>();
	while (current && !visited.has(current.workspace)) {
		visited.add(current.workspace);
		const roles = db.rolesByWorkspace.get(current.workspace);
		if (roles) {
			for (const key of partyKeys) {
				if (roles.has(key)) return true;
			}
		}
		if (current.private !== 0) break;
		current = current.parent ? db.workspaces.get(current.parent) : undefined;
	}
	return false;
}

/** Projects a parsed DB into a person-scoped ArchiveSnapshot. */
export function buildArchiveSnapshotForPerson(
	db: ParsedArchiveDb,
	personId: string,
	generatedAt = Date.now(),
): ArchiveSnapshot {
	const personMarks = db.readAtByPerson.get(personId);
	const items: ArchivedItem[] = [];

	for (const ws of db.workspaces.values()) {
		if (ws.kind === ROOT_KIND) continue;
		if (!isRowArchived(ws)) continue;

		// Skip children that were only implicitly archived because their parent workspace is archived.
		const parent = ws.parent ? db.workspaces.get(ws.parent) : undefined;
		if (ws.archived === 0 && parent && isRowArchived(parent)) continue;

		if (!canPersonSeeWorkspace(ws, personId, db)) continue;

		const category: ArchiveCategory = ws.kind === SESSION_KIND ? "session" : "place";
		const parentIsRoot = !parent || parent.kind === ROOT_KIND;
		const parentName = parentIsRoot ? null : parent.name || "Workspace";
		const parentKind = parentIsRoot ? null : parent.kind;

		const archivedAt = ws.archivedAt > 0 ? ws.archivedAt : null;
		const createdAt = ws.madeAt > 0 ? ws.madeAt : extractUuidV7Ms(ws.workspace);
		const updatedAt = ws.touchedAt > 0 ? ws.touchedAt : null;
		const lastViewedAt = personMarks?.get(ws.workspace) ?? null;

		items.push({
			id: ws.workspace,
			name: ws.name || ws.workspace.slice(0, 8),
			rawKind: ws.kind,
			category,
			parentId: ws.parent,
			parentName,
			parentKind,
			archivedAt,
			createdAt,
			updatedAt,
			lastViewedAt,
		});
	}

	return {
		generatedAt,
		rootId: db.rootId,
		items,
	};
}

async function fileFingerprint(filePath: string): Promise<string> {
	try {
		const info = await stat(filePath);
		return `${info.mtimeMs}:${info.size}`;
	} catch {
		return "missing";
	}
}

/**
 * Cached read-only reader for archived workspaces in `server/store.sqlite`.
 * Invalidates automatically when `(mtimeMs, size)` changes on `store.sqlite` or `store.sqlite-wal`.
 */
export class ArchiveIndex {
	readonly #serverDbPath: string;
	readonly #serverWalPath: string;
	#cachedKey: string | null = null;
	#cachedDb: ParsedArchiveDb | null = null;

	constructor(dataDir: string) {
		this.#serverDbPath = path.join(dataDir, "server", "store.sqlite");
		this.#serverWalPath = `${this.#serverDbPath}-wal`;
	}

	async listForPerson(personId: string, options?: { readonly forceRefresh?: boolean }): Promise<ArchiveSnapshot> {
		const [dbFp, walFp] = await Promise.all([
			fileFingerprint(this.#serverDbPath),
			fileFingerprint(this.#serverWalPath),
		]);
		const key = `${dbFp}|${walFp}`;

		let parsed = this.#cachedDb;
		if (!parsed || this.#cachedKey !== key || options?.forceRefresh) {
			// Yield once before synchronous SQLite read so concurrent I/O stays responsive.
			await new Promise<void>((resolve) => setImmediate(resolve));
			parsed = dbFp === "missing" ? emptyParsedDb() : readArchiveDb(this.#serverDbPath);
			this.#cachedDb = parsed;
			this.#cachedKey = key;
		}

		return buildArchiveSnapshotForPerson(parsed, personId);
	}
}
