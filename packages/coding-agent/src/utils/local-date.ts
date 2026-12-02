/** formatLocalCalendarDate formats a Date as YYYY-MM-DD in the host local timezone. */
export function formatLocalCalendarDate(date: Date = new Date()): string {
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

export interface LocalDateTime {
	readonly calendarDate: string;
	readonly formatted: string;
}

/**
 * formatLocalDateTime formats a Date in the host local timezone as
 * `YYYY-MM-DD HH:MM (<IANA>, UTC±HH:MM)` alongside its `YYYY-MM-DD` calendar date.
 */
export function formatLocalDateTime(date: Date = new Date()): LocalDateTime {
	const calendarDate = formatLocalCalendarDate(date);
	const hours = String(date.getHours()).padStart(2, "0");
	const minutes = String(date.getMinutes()).padStart(2, "0");
	const offsetMinutes = -date.getTimezoneOffset();
	const sign = offsetMinutes >= 0 ? "+" : "-";
	const absOffset = Math.abs(offsetMinutes);
	const offsetHours = String(Math.floor(absOffset / 60)).padStart(2, "0");
	const offsetMins = String(absOffset % 60).padStart(2, "0");
	const utcOffset = `UTC${sign}${offsetHours}:${offsetMins}`;
	let timeZone: string | undefined;
	try {
		timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	} catch {
		timeZone = undefined;
	}
	const tzLabel = !timeZone || (timeZone === "UTC" && offsetMinutes === 0) ? utcOffset : `${timeZone}, ${utcOffset}`;
	return {
		calendarDate,
		formatted: `${calendarDate} ${hours}:${minutes} (${tzLabel})`,
	};
}
