import { Calendar as CalendarIcon, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { type DateRange, DayPicker } from "react-day-picker";
import { Button } from "@/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface TimeRangePreset {
	value: string;
	label: string;
	shortLabel?: string;
}

export const DEFAULT_TIME_RANGE_PRESETS: TimeRangePreset[] = [
	{ value: "1h", label: "近 1 小时", shortLabel: "1小时" },
	{ value: "6h", label: "近 6 小时", shortLabel: "6小时" },
	{ value: "24h", label: "近 24 小时", shortLabel: "24小时" },
	{ value: "7d", label: "近 7 天", shortLabel: "7天" },
	{ value: "14d", label: "近 14 天", shortLabel: "14天" },
	{ value: "30d", label: "近 30 天", shortLabel: "30天" },
	{ value: "90d", label: "近 90 天", shortLabel: "90天" },
	{ value: "all", label: "全部历史", shortLabel: "全部" },
];

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

function fmtDate(d: Date): string {
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function fmtTime(d: Date): string {
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function parseCustomRange(value: string): {
	range?: DateRange;
	fromTime: string;
	toTime: string;
} {
	if (!value.startsWith("custom:")) {
		return { fromTime: "00:00", toTime: "23:59" };
	}
	const [fromRaw, toRaw] = value.slice("custom:".length).split("..");
	const from = fromRaw ? new Date(fromRaw) : undefined;
	const to = toRaw ? new Date(toRaw) : undefined;
	const validFrom = from && !Number.isNaN(from.getTime()) ? from : undefined;
	const validTo = to && !Number.isNaN(to.getTime()) ? to : undefined;
	return {
		range: validFrom ? { from: validFrom, to: validTo } : undefined,
		fromTime: validFrom ? fmtTime(validFrom) : "00:00",
		toTime: validTo ? fmtTime(validTo) : "23:59",
	};
}

function combineDateAndTime(date: Date, hhmm: string, isEnd: boolean): Date {
	const [hStr, mStr] = hhmm.split(":");
	const h = Number.parseInt(hStr ?? "", 10);
	const m = Number.parseInt(mStr ?? "", 10);
	const safeH = Number.isFinite(h) && h >= 0 && h <= 23 ? h : isEnd ? 23 : 0;
	const safeM = Number.isFinite(m) && m >= 0 && m <= 59 ? m : isEnd ? 59 : 0;
	return new Date(
		date.getFullYear(),
		date.getMonth(),
		date.getDate(),
		safeH,
		safeM,
		isEnd ? 59 : 0,
		0,
	);
}

export function formatTimeRangeDisplay(
	value: string,
	presets: TimeRangePreset[] = DEFAULT_TIME_RANGE_PRESETS,
): string {
	const hit = presets.find((p) => p.value === value);
	if (hit) return hit.label;
	if (value.startsWith("custom:")) {
		const { range, fromTime, toTime } = parseCustomRange(value);
		if (range?.from && range?.to) {
			const sameDay = fmtDate(range.from) === fmtDate(range.to);
			if (sameDay) {
				return `${fmtDate(range.from)} ${fromTime}–${toTime}`;
			}
			const fullDays = fromTime === "00:00" && toTime === "23:59";
			return fullDays
				? `${fmtDate(range.from)} ~ ${fmtDate(range.to)}`
				: `${fmtDate(range.from)} ${fromTime} ~ ${fmtDate(range.to)} ${toTime}`;
		}
	}
	return value;
}

export function TrafficDateRangePicker({
	value,
	onChange,
	presets = DEFAULT_TIME_RANGE_PRESETS,
	className,
}: {
	value: string;
	onChange: (nextValue: string) => void;
	presets?: TimeRangePreset[];
	className?: string;
}) {
	const [open, setOpen] = useState(false);
	const parsed = useMemo(() => parseCustomRange(value), [value]);
	const [draftRange, setDraftRange] = useState<DateRange | undefined>(
		parsed.range,
	);
	const [fromTime, setFromTime] = useState(parsed.fromTime);
	const [toTime, setToTime] = useState(parsed.toTime);

	const handleOpenChange = (nextOpen: boolean) => {
		if (nextOpen) {
			const cur = parseCustomRange(value);
			setDraftRange(cur.range);
			setFromTime(cur.fromTime);
			setToTime(cur.toTime);
		}
		setOpen(nextOpen);
	};

	const triggerLabel = useMemo(
		() => formatTimeRangeDisplay(value, presets),
		[value, presets],
	);

	const handleApplyCustom = () => {
		if (!draftRange?.from) return;
		const startDate = combineDateAndTime(draftRange.from, fromTime, false);
		const endBase = draftRange.to ?? draftRange.from;
		const endDate = combineDateAndTime(endBase, toTime, true);
		onChange(`custom:${startDate.toISOString()}..${endDate.toISOString()}`);
		setOpen(false);
	};

	return (
		<Popover open={open} onOpenChange={handleOpenChange}>
			<PopoverTrigger>
				<Button
					type="button"
					variant="outline"
					size="sm"
					className={cn(
						"h-8 gap-1.5 font-normal text-xs tabular-nums",
						value.startsWith("custom:") && "border-primary/50 text-foreground",
						className,
					)}
				>
					<CalendarIcon className="size-3.5 text-muted-foreground" />
					<span>{triggerLabel}</span>
					<ChevronDown className="size-3.5 text-muted-foreground/80" />
				</Button>
			</PopoverTrigger>

			<PopoverContent className="w-auto max-w-[95vw] p-0">
				<div className="flex flex-col sm:flex-row">
					{/* Single unified preset sidebar */}
					<div className="flex flex-wrap gap-1 border-border/70 border-b p-2 sm:w-32 sm:flex-col sm:border-r sm:border-b-0">
						{presets.map((preset) => {
							const active = value === preset.value;
							return (
								<button
									key={preset.value}
									type="button"
									onClick={() => {
										onChange(preset.value);
										setOpen(false);
									}}
									className={cn(
										"rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
										active
											? "bg-primary font-medium text-primary-foreground"
											: "text-muted-foreground hover:bg-muted hover:text-foreground",
									)}
								>
									{preset.label}
								</button>
							);
						})}
					</div>

					{/* Calendar range picker + fine time inputs */}
					<div className="flex flex-col p-3">
						<DayPicker
							mode="range"
							selected={draftRange}
							onSelect={setDraftRange}
							disabled={{ after: new Date() }}
							weekStartsOn={1}
							showOutsideDays
							formatters={{
								formatCaption: (date) =>
									`${date.getFullYear()}年 ${date.getMonth() + 1}月`,
								formatWeekdayName: (date) =>
									["日", "一", "二", "三", "四", "五", "六"][date.getDay()] ??
									"",
							}}
							components={{
								Chevron: ({ orientation }) =>
									orientation === "left" ? (
										<ChevronLeft className="size-4" />
									) : (
										<ChevronRight className="size-4" />
									),
							}}
							classNames={{
								root: "relative select-none",
								months: "relative flex flex-col sm:flex-row gap-4",
								month: "w-[224px] space-y-2.5",
								month_caption:
									"flex h-7 items-center justify-center text-xs font-medium text-foreground",
								nav: "absolute inset-x-0 top-0 flex h-7 items-center justify-between",
								button_previous:
									"inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground",
								button_next:
									"inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground",
								month_grid: "w-full border-collapse",
								weekdays: "grid grid-cols-7",
								weekday:
									"flex h-7 w-8 items-center justify-center text-[11px] font-normal text-muted-foreground",
								weeks: "space-y-0.5",
								week: "grid grid-cols-7",
								day: "flex size-8 items-center justify-center p-0 text-center text-xs",
								day_button:
									"inline-flex size-8 items-center justify-center rounded-md text-xs tabular-nums transition-colors hover:bg-muted hover:text-foreground",
								selected: "bg-primary/15 text-foreground",
								range_start:
									"rounded-l-md bg-primary text-primary-foreground [&>button]:bg-primary [&>button]:text-primary-foreground [&>button]:hover:bg-primary",
								range_end:
									"rounded-r-md bg-primary text-primary-foreground [&>button]:bg-primary [&>button]:text-primary-foreground [&>button]:hover:bg-primary",
								range_middle:
									"rounded-none bg-primary/15 text-foreground [&>button]:rounded-none [&>button]:hover:bg-primary/25",
								today: "font-semibold text-primary",
								outside: "text-muted-foreground/40",
								disabled: "pointer-events-none opacity-30",
							}}
						/>

						<div className="mt-3 flex items-center justify-between gap-2 border-border/70 border-t pt-2.5">
							<div className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
								<input
									type="time"
									aria-label="开始时间"
									value={fromTime}
									onChange={(e) => setFromTime(e.target.value)}
									className="h-7 w-[88px] rounded-md border border-border bg-background px-1.5 text-xs text-foreground"
								/>
								<span>–</span>
								<input
									type="time"
									aria-label="结束时间"
									value={toTime}
									onChange={(e) => setToTime(e.target.value)}
									className="h-7 w-[88px] rounded-md border border-border bg-background px-1.5 text-xs text-foreground"
								/>
							</div>
							<Button
								type="button"
								size="sm"
								className="h-7 shrink-0 px-2.5 text-xs"
								disabled={!draftRange?.from}
								onClick={handleApplyCustom}
							>
								应用
							</Button>
						</div>
					</div>
				</div>
			</PopoverContent>
		</Popover>
	);
}
