/**
 * Theme utilities that stay backward-compatible with existing callers
 * while syncing with next-themes (storage key "theme", class "dark").
 *
 * The ThemeProvider from next-themes is mounted in __root.tsx.
 * This module re-exports `useTheme` with a simplified `{ theme, toggle }` API
 * matching the original contract used throughout the app.
 */

import { useTheme as useNextTheme } from "next-themes";
import { useEffect, useState } from "react";

export type Theme = "light" | "dark";

export function useTheme(): { theme: Theme; toggle: () => void } {
	const { resolvedTheme, setTheme } = useNextTheme();
	const [mounted, setMounted] = useState(false);

	useEffect(() => {
		setMounted(true);
	}, []);

	const theme: Theme = mounted && resolvedTheme === "dark" ? "dark" : "light";

	return {
		theme,
		toggle: () => setTheme(theme === "dark" ? "light" : "dark"),
	};
}
