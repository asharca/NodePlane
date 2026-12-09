/**
 * Context-aware command registry for the global Cmd/Ctrl+K Command Palette.
 *
 * Allows individual routes to register page-specific commands that surface
 * at the top of the Cmd/Ctrl+K palette while that page is active.
 */

import { type ReactNode, useEffect, useRef, useSyncExternalStore } from "react";

export interface PageCommand {
	id: string;
	label: string;
	description?: string;
	keywords?: string[];
	icon?: ReactNode;
	run: () => void;
}

type Listener = () => void;

const listeners = new Set<Listener>();
const commandBuckets = new Map<string, PageCommand[]>();
let cachedCommands: PageCommand[] = [];

function rebuildSnapshots() {
	cachedCommands = Array.from(commandBuckets.values()).flat();
	for (const fn of listeners) fn();
}

function subscribe(fn: Listener) {
	listeners.add(fn);
	return () => {
		listeners.delete(fn);
	};
}

export function isMacPlatform(): boolean {
	if (typeof navigator === "undefined") return false;
	return /mac|iphone|ipad|ipod/i.test(
		navigator.platform || navigator.userAgent,
	);
}

export function getModKeyLabel(): string {
	return isMacPlatform() ? "⌘" : "Ctrl";
}

/**
 * Subscribe to the current page's registered context commands.
 */
export function useRegisteredPageCommands(): PageCommand[] {
	return useSyncExternalStore(
		subscribe,
		() => cachedCommands,
		() => [],
	);
}

/**
 * Register page-level context commands while a route/component is mounted.
 */
export function usePageCommands(bucketId: string, commands: PageCommand[]) {
	const latestRef = useRef(commands);
	latestRef.current = commands;

	const signature = commands
		.map((c) => `${c.id}:${c.label}:${c.description ?? ""}`)
		.join("|");

	// biome-ignore lint/correctness/useExhaustiveDependencies: re-register when command identities/labels change
	useEffect(() => {
		const wrapped: PageCommand[] = latestRef.current.map((cmd, idx) => ({
			...cmd,
			run: () => latestRef.current[idx]?.run(),
		}));
		commandBuckets.set(bucketId, wrapped);
		rebuildSnapshots();
		return () => {
			commandBuckets.delete(bucketId);
			rebuildSnapshots();
		};
	}, [bucketId, signature]);
}
