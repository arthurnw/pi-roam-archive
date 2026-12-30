import {
	type Admission,
	allow,
	constant,
	defineFacet,
	deny,
	type PersonId,
	type PiRoamPrincipal,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { ArchiveService, type ArchiveSnapshot } from "./contract.ts";
import { messages } from "./messages.ts";
import { RailArchivePreviewLimit } from "./preferences.ts";
import { ArchiveIndex } from "./src/archive-index.ts";

const DENIED: Admission<never> = deny("archive: sign in required", messages.message("notAllowed"));

function admitArchive(
	_params: Record<string, never>,
	principal: PiRoamPrincipal,
): Watchable<Admission<{ readonly person: PersonId }>> {
	return constant(principal.kind === "person" ? allow({ person: principal.person }) : DENIED);
}

export default defineFacet((host, self) => {
	self.contribute(Preferences, [RailArchivePreviewLimit]);

	const indices = new Map<string, ArchiveIndex>();
	const inFlight = new Map<string, Promise<ArchiveSnapshot>>();

	function getIndex(dataDir: string): ArchiveIndex {
		let index = indices.get(dataDir);
		if (!index) {
			index = new ArchiveIndex(dataDir);
			indices.set(dataDir, index);
		}
		return index;
	}

	host.serve(
		ArchiveService,
		(_params, _principal, admitted, objSelf) => {
			const runtime = objSelf.registry(ServerRuntime);
			return {
				list: async ({ forceRefresh }) => {
					const dataDir = runtime.value.dataDir;
					const key = `${dataDir}|${admitted.person}|${forceRefresh ? "1" : "0"}`;
					const existing = inFlight.get(key);
					if (existing) return existing;

					const index = getIndex(dataDir);
					const promise = index
						.listForPerson(admitted.person, {
							...(forceRefresh !== undefined ? { forceRefresh } : {}),
						})
						.finally(() => {
							if (inFlight.get(key) === promise) inFlight.delete(key);
						});
					inFlight.set(key, promise);
					return promise;
				},
			};
		},
		{ admit: admitArchive },
	);
});
