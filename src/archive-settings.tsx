import { ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type PreferenceSectionProps, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useCallback, useEffect, useState } from "react";
import { messages } from "../messages.ts";
import {
	clampRailArchivePreviewLimit,
	MAX_RAIL_ARCHIVE_PREVIEW_LIMIT,
	MIN_RAIL_ARCHIVE_PREVIEW_LIMIT,
	mirrorRailArchivePreviewLimit,
	RailArchivePreviewLimit,
} from "../preferences.ts";
import "./archive.css";

const PRESET_LIMITS = [0, 3, 5, 10, 20] as const;

export function ArchivePreferencesSection(_props: PreferenceSectionProps) {
	const { t } = useMessages(messages);
	const [limit, setLimit] = usePreference(RailArchivePreviewLimit);
	const [draft, setDraft] = useState(String(limit));
	const saveAction = useAction();
	const { run: runSave, error: saveError } = saveAction;

	useEffect(() => {
		setDraft(String(limit));
		mirrorRailArchivePreviewLimit(limit);
	}, [limit]);

	const commit = useCallback(
		(nextRaw: number) => {
			const next = clampRailArchivePreviewLimit(nextRaw);
			setDraft(String(next));
			mirrorRailArchivePreviewLimit(next);
			void runSave((ctx) => setLimit(next, ctx));
		},
		[runSave, setLimit],
	);

	return (
		<div className="anw-archive-settings">
			<div className="anw-archive-settings__card">
				<div className="anw-archive-settings__header">
					<h3 className="anw-archive-settings__title">{t("railLimitSettingTitle")}</h3>
					<p className="anw-archive-settings__help">{t("railLimitSettingHelp")}</p>
				</div>

				<div className="anw-archive-settings__controls">
					<fieldset className="anw-archive__segmented" aria-label={t("railLimitSettingTitle")}>
						{PRESET_LIMITS.map((preset) => (
							<button
								key={preset}
								type="button"
								className="anw-archive__seg-btn"
								data-active={limit === preset ? "true" : "false"}
								onClick={() => commit(preset)}
							>
								{preset}
							</button>
						))}
					</fieldset>

					<input
						aria-label={t("railLimitSettingTitle")}
						className="anw-archive-settings__number"
						max={MAX_RAIL_ARCHIVE_PREVIEW_LIMIT}
						min={MIN_RAIL_ARCHIVE_PREVIEW_LIMIT}
						onBlur={() => commit(Number.parseInt(draft, 10))}
						onChange={(event) => {
							const value = event.target.value;
							setDraft(value);
							if (value.trim() !== "") {
								const parsed = Number.parseInt(value, 10);
								if (Number.isFinite(parsed)) {
									commit(parsed);
								}
							}
						}}
						type="number"
						value={draft}
					/>
				</div>

				<p className="anw-archive-settings__hint">{t("railLimitZeroHint")}</p>
				<ErrorLine text={saveError} />
			</div>
		</div>
	);
}
