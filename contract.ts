import {
	arr,
	bool,
	method,
	nullable,
	num,
	obj,
	oneOf,
	opt,
	PersonId,
	Server,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { archivePlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

/** The Archive Pi Roam App (Home tile & full-page app; no workspace route). */
export const ArchiveApp = archivePlugin.app("app");

export const ArchiveCategorySchema = oneOf("session", "place");
export type ArchiveCategory = Static<typeof ArchiveCategorySchema>;

export const ArchivedItemSchema = obj({
	id: str(),
	name: str(),
	rawKind: str(),
	category: ArchiveCategorySchema,
	parentId: str(),
	parentName: nullable(str()),
	parentKind: nullable(str()),
	archivedAt: nullable(num()),
	createdAt: nullable(num()),
	updatedAt: nullable(num()),
	lastViewedAt: nullable(num()),
});
export type ArchivedItem = Static<typeof ArchivedItemSchema>;

export const ArchiveSnapshotSchema = obj({
	generatedAt: num(),
	rootId: nullable(str()),
	items: arr(ArchivedItemSchema),
});
export type ArchiveSnapshot = Static<typeof ArchiveSnapshotSchema>;

/** Server-side read-only Archive index service. */
export const ArchiveService = archivePlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ person: PersonId }),
	state: {},
	methods: {
		list: method(
			obj({
				forceRefresh: opt(bool()),
			}),
			ArchiveSnapshotSchema,
		),
	},
});
