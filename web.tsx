import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { ArchiveIcon, appView } from "@earendil-works/pi-roam/v1/web";
import { homePart } from "@earendil-works/pi-roam/v1/web/home";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { ArchiveApp } from "./contract.ts";
import { ArchiveTile } from "./home-tile.tsx";
import { messages } from "./messages.ts";
import { archivePlugin } from "./plugin.ts";
import { ArchiveAppView } from "./src/archive-app.tsx";
import { ArchivePreferencesSection } from "./src/archive-settings.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);

	appView(self, {
		id: ArchiveApp,
		title: messages.message("app"),
		icon: ArchiveIcon,
		component: ArchiveAppView,
	});

	homePart(self, {
		slot: "tile",
		part: archivePlugin.id("tile"),
		component: ArchiveTile,
	});

	preferenceSection(self, {
		name: "archive",
		title: messages.message("app"),
		icon: ArchiveIcon,
		component: ArchivePreferencesSection,
	});
});
