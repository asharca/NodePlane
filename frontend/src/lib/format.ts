export function formatBytes(b: number): string {
	if (b === 0) return "—";
	if (b < 1024) return `${b} B`;
	if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
	if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
	if (b < 1024 * 1024 * 1024 * 1024)
		return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
	return `${(b / (1024 * 1024 * 1024 * 1024)).toFixed(2)} TB`;
}

export function formatSpeed(kbps: number): string {
	return kbps >= 1024 ? `${(kbps / 1024).toFixed(1)} MB/s` : `${kbps} KB/s`;
}

export function formatRateBps(bps: number): string {
	if (bps <= 0) return "0 B/s";
	if (bps < 1024) return `${bps} B/s`;
	if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
	return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
}
