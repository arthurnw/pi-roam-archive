import { homePath, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { HomeTileProps, PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { useLayoutEffect } from "react";
import { ArchiveApp } from "./contract.ts";
import { messages } from "./messages.ts";

/** Archive box with lid and handle slot on Pi Roam's 5×5 pixel grid. */
const ARCHIVE_GLYPH: PixelGlyph = {
	columns: 5,
	cells: [
		// Lid
		[0, 0, "cyan"],
		[1, 0, "cyan"],
		[2, 0, "cyan"],
		[3, 0, "cyan"],
		[4, 0, "cyan"],
		// Box body with handle slot at (2, 2)
		[0, 1, "blue"],
		[1, 1, "blue"],
		[2, 1, "blue"],
		[3, 1, "blue"],
		[4, 1, "blue"],
		[0, 2, "blue"],
		[1, 2, "yellow"],
		[2, 2, "yellow"],
		[3, 2, "yellow"],
		[4, 2, "blue"],
		[0, 3, "blue"],
		[1, 3, "blue"],
		[2, 3, "blue"],
		[3, 3, "blue"],
		[4, 3, "blue"],
		[1, 4, "coral"],
		[2, 4, "coral"],
		[3, 4, "coral"],
	],
};

export function ArchiveTile({ onTile }: HomeTileProps) {
	const { t } = useMessages(messages);
	const title = t("app");
	useLayoutEffect(() => onTile({ title, glyph: ARCHIVE_GLYPH, path: homePath([], ArchiveApp) }), [onTile, title]);
	return null;
}
