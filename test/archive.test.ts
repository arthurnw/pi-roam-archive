import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { ArchivedItem } from "../contract.ts";
import { clampRailArchivePreviewLimit } from "../preferences.ts";
import { ArchiveIndex, buildArchiveSnapshotForPerson, readArchiveDb } from "../src/archive-index.ts";
import {
	ALL_PARENTS_FILTER,
	buildParentOptions,
	effectiveArchivedAt,
	extractUuidV7Ms,
	filterArchivedItems,
	GLOBAL_PARENT_FILTER,
	nextArchiveSort,
	sortArchivedItems,
} from "../src/archive-model.ts";

function makeItem(overrides: Partial<ArchivedItem> & { id: string; name: string }): ArchivedItem {
	return {
		rawKind: "pi.sessions.session",
		category: "session",
		parentId: "root",
		parentName: null,
		parentKind: null,
		archivedAt: 1_000,
		createdAt: 500,
		updatedAt: 900,
		lastViewedAt: null,
		...overrides,
	};
}

describe("archive-model", () => {
	it("extracts UUIDv7 timestamps and ignores non-v7 IDs", () => {
		const ms = extractUuidV7Ms("01a2bdce-5382-70dd-a0d1-c15880728fe8");
		assert.equal(ms, 0x01a2bdce5382);
		assert.equal(extractUuidV7Ms("not-a-uuid"), null);
		assert.equal(extractUuidV7Ms("01a2bdce-5382-40dd-a0d1-c15880728fe8"), null);
	});

	it("prefers archivedAt and falls back to updatedAt then createdAt", () => {
		assert.equal(effectiveArchivedAt({ archivedAt: 500, updatedAt: 400, createdAt: 300 }), 500);
		assert.equal(effectiveArchivedAt({ archivedAt: null, updatedAt: 400, createdAt: 300 }), 400);
		assert.equal(effectiveArchivedAt({ archivedAt: 0, updatedAt: 400, createdAt: 300 }), 400);
		assert.equal(effectiveArchivedAt({ archivedAt: null, updatedAt: null, createdAt: 300 }), 300);
		assert.equal(effectiveArchivedAt({ archivedAt: null, updatedAt: null, createdAt: null }), null);
	});

	it("filters by multi-term query (title + parent name), parent place, and category", () => {
		const items: ArchivedItem[] = [
			makeItem({ id: "1", name: "Fix rail drawer", parentId: "p1", parentName: "Pi Roam" }),
			makeItem({ id: "2", name: "Spend dashboard", parentId: "root", parentName: null }),
			makeItem({
				id: "3",
				name: "Old project",
				rawKind: "pi.coding.project",
				category: "place",
				parentId: "root",
				parentName: null,
			}),
		];

		// Multi-term matching across name + parentName
		const byQuery = filterArchivedItems(items, {
			query: "roam drawer",
			parentId: ALL_PARENTS_FILTER,
			category: "all",
		});
		assert.deepEqual(
			byQuery.map((i) => i.id),
			["1"],
		);

		// Global filter matches parentName === null
		const byGlobal = filterArchivedItems(items, {
			query: "",
			parentId: GLOBAL_PARENT_FILTER,
			category: "all",
		});
		assert.deepEqual(
			byGlobal.map((i) => i.id),
			["2", "3"],
		);

		// Category filter
		const placesOnly = filterArchivedItems(items, {
			query: "",
			parentId: ALL_PARENTS_FILTER,
			category: "place",
		});
		assert.deepEqual(
			placesOnly.map((i) => i.id),
			["3"],
		);
	});

	it("sorts by archivedAt with updatedAt fallback, created, updated, viewed (nulls last), and name", () => {
		const items: ArchivedItem[] = [
			makeItem({ id: "a", name: "Task 10", archivedAt: null, updatedAt: 300, createdAt: 100, lastViewedAt: null }),
			makeItem({ id: "b", name: "Task 2", archivedAt: 200, updatedAt: 150, createdAt: 250, lastViewedAt: 180 }),
			makeItem({ id: "c", name: "Task 1", archivedAt: 400, updatedAt: 100, createdAt: 50, lastViewedAt: 350 }),
		];

		// Archived desc: c (400) > a (fallback 300) > b (200)
		assert.deepEqual(
			sortArchivedItems(items, { field: "archived", direction: "descending" }).map((i) => i.id),
			["c", "a", "b"],
		);

		// Viewed asc: nulls MUST stay at the end -> b (180), c (350), a (null)
		assert.deepEqual(
			sortArchivedItems(items, { field: "viewed", direction: "ascending" }).map((i) => i.id),
			["b", "c", "a"],
		);

		// Viewed desc: c (350), b (180), a (null)
		assert.deepEqual(
			sortArchivedItems(items, { field: "viewed", direction: "descending" }).map((i) => i.id),
			["c", "b", "a"],
		);

		// Name asc (numeric collation): Task 1, Task 2, Task 10
		assert.deepEqual(
			sortArchivedItems(items, { field: "name", direction: "ascending" }).map((i) => i.id),
			["c", "b", "a"],
		);

		// nextArchiveSort flips active and uses natural direction for new field
		assert.deepEqual(nextArchiveSort({ field: "archived", direction: "descending" }, "archived"), {
			field: "archived",
			direction: "ascending",
		});
		assert.deepEqual(nextArchiveSort({ field: "archived", direction: "descending" }, "name"), {
			field: "name",
			direction: "ascending",
		});
	});

	it("builds parent options ordered by count descending", () => {
		const items: ArchivedItem[] = [
			makeItem({ id: "1", name: "A", parentId: "p1", parentName: "Alpha" }),
			makeItem({ id: "2", name: "B", parentId: "p2", parentName: "Beta" }),
			makeItem({ id: "3", name: "C", parentId: "p2", parentName: "Beta" }),
			makeItem({ id: "4", name: "D", parentId: "root", parentName: null }),
		];
		const opts = buildParentOptions(items, "Global");
		assert.deepEqual(
			opts.map((o) => [o.id, o.name, o.count]),
			[
				["p2", "Beta", 2],
				[GLOBAL_PARENT_FILTER, "Global", 1],
				["p1", "Alpha", 1],
			],
		);
	});

	it("clamps rail archive preview limit cleanly", () => {
		assert.equal(clampRailArchivePreviewLimit(5), 5);
		assert.equal(clampRailArchivePreviewLimit(0), 0);
		assert.equal(clampRailArchivePreviewLimit(-10), 0);
		assert.equal(clampRailArchivePreviewLimit(999), 100);
		assert.equal(clampRailArchivePreviewLimit("12"), 12);
		assert.equal(clampRailArchivePreviewLimit("not-a-number"), 5);
	});
});

describe("ArchiveIndex (SQLite read-only)", () => {
	function createFixtureDb(dir: string): string {
		const serverDir = path.join(dir, "server");
		const dbPath = path.join(serverDir, "store.sqlite");
		const db = new DatabaseSync(dbPath);
		try {
			db.exec(`
				CREATE TABLE "pi.things.store:pi.things.workspaces" (
					"workspace" TEXT PRIMARY KEY,
					"kind" TEXT NOT NULL,
					"name" TEXT NOT NULL,
					"parent" TEXT NOT NULL,
					"pathText" TEXT NOT NULL,
					"private" INTEGER NOT NULL DEFAULT 0,
					"madeAt" INTEGER NOT NULL DEFAULT 0,
					"touchedAt" INTEGER NOT NULL DEFAULT 0,
					"archivedAt" INTEGER NOT NULL DEFAULT 0,
					"archived" INTEGER NOT NULL DEFAULT 0
				);
				CREATE TABLE "pi.things.store:pi.things.marks" (
					"person" TEXT NOT NULL,
					"row" TEXT NOT NULL,
					"mark" TEXT NOT NULL,
					"value" TEXT NOT NULL,
					PRIMARY KEY ("person", "row", "mark")
				);
				CREATE TABLE "pi.things.store:pi.things.owner" (
					"mark" TEXT PRIMARY KEY,
					"person" TEXT NOT NULL
				);
				CREATE TABLE "pi.things.store:pi.things.roles" (
					"at" TEXT NOT NULL,
					"partyKey" TEXT NOT NULL,
					"role" TEXT NOT NULL,
					PRIMARY KEY ("at", "partyKey")
				);
				CREATE TABLE "pi.things.store:pi.things.group-members" (
					"group" TEXT NOT NULL,
					"person" TEXT NOT NULL,
					PRIMARY KEY ("group", "person")
				);
			`);

			db.prepare(`INSERT INTO "pi.things.store:pi.things.owner" (mark, person) VALUES ('owner', 'owner-1')`).run();

			const insWs = db.prepare(`
				INSERT INTO "pi.things.store:pi.things.workspaces"
				(workspace, kind, name, parent, pathText, private, madeAt, touchedAt, archivedAt, archived)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`);

			// Root
			insWs.run("root", "pi.things.pi", "Global", "", "/root", 0, 100, 100, 0, 0);
			// Active project
			insWs.run("proj-1", "pi.coding.project", "Project One", "root", "/root/proj-1", 0, 200, 200, 0, 0);
			// Private project
			insWs.run("proj-priv", "pi.coding.project", "Secret Project", "root", "/root/proj-priv", 1, 200, 200, 0, 0);
			// Archived session under proj-1
			insWs.run(
				"sess-1",
				"pi.sessions.session",
				"Archived One",
				"proj-1",
				"/root/proj-1/sess-1",
				0,
				300,
				400,
				500,
				1,
			);
			// Archived session under proj-priv
			insWs.run(
				"sess-secret",
				"pi.sessions.session",
				"Secret Session",
				"proj-priv",
				"/root/proj-priv/sess-secret",
				0,
				310,
				410,
				510,
				1,
			);
			// Archived project + implicitly archived child (archived = 0, archivedAt = 600)
			insWs.run("proj-old", "pi.coding.project", "Old Project", "root", "/root/proj-old", 0, 150, 250, 600, 1);
			insWs.run(
				"sess-implicit",
				"pi.sessions.session",
				"Implicit Child",
				"proj-old",
				"/root/proj-old/sess-implicit",
				0,
				160,
				260,
				600,
				0,
			);

			// Read marks
			const insMark = db.prepare(`
				INSERT INTO "pi.things.store:pi.things.marks" (person, row, mark, value)
				VALUES (?, ?, 'pi.sessions.read-at', ?)
			`);
			insMark.run("owner-1", "sess-1", "450");
			insMark.run("guest-1", "sess-1", "420");

			// Roles: guest-1 has role on root, so sees proj-1/sess-1 & proj-old, but NOT proj-priv/sess-secret
			db.prepare(
				`INSERT INTO "pi.things.store:pi.things.roles" (at, partyKey, role) VALUES ('root', 'person/guest-1', 'viewer')`,
			).run();
		} finally {
			db.close();
		}
		return dbPath;
	}

	it("reads archived workspaces, resolves per-person lastViewedAt, and enforces access boundaries", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "anw-archive-test-"));
		const serverDir = path.join(dir, "server");
		await import("node:fs/promises").then((fs) => fs.mkdir(serverDir, { recursive: true }));
		try {
			const dbPath = createFixtureDb(dir);
			const parsed = readArchiveDb(dbPath);

			// Owner sees all 3 directly archived items (sess-implicit excluded because parent proj-old is archived)
			const ownerSnap = buildArchiveSnapshotForPerson(parsed, "owner-1", 1000);
			assert.deepEqual(ownerSnap.items.map((i) => i.id).sort(), ["proj-old", "sess-1", "sess-secret"]);
			const ownerSess1 = ownerSnap.items.find((i) => i.id === "sess-1");
			assert.equal(ownerSess1?.parentName, "Project One");
			assert.equal(ownerSess1?.lastViewedAt, 450);
			assert.equal(ownerSess1?.archivedAt, 500);

			// Guest sees proj-old and sess-1, but NOT sess-secret (blocked by proj-priv private=1)
			const guestSnap = buildArchiveSnapshotForPerson(parsed, "guest-1", 1000);
			assert.deepEqual(guestSnap.items.map((i) => i.id).sort(), ["proj-old", "sess-1"]);
			assert.equal(guestSnap.items.find((i) => i.id === "sess-1")?.lastViewedAt, 420);

			// ArchiveIndex caches and returns same result
			const index = new ArchiveIndex(dir);
			const snap1 = await index.listForPerson("owner-1");
			const snap2 = await index.listForPerson("owner-1");
			assert.equal(snap1.items.length, 3);
			assert.equal(snap2.items.length, 3);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
