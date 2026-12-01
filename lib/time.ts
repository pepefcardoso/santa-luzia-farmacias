export const APP_TIMEZONE = "America/Sao_Paulo";
export const APP_LOCALE = "pt-BR";

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export function createFixedClock(isoUtc: string): Clock {
  const fixedMs = Date.parse(isoUtc);
  if (Number.isNaN(fixedMs)) {
    throw new RangeError(`Invalid ISO timestamp: ${isoUtc}`);
  }
  return {
    now: () => new Date(fixedMs),
  };
}

export function toIsoUtc(date: Date): string {
  return date.toISOString();
}

export function formatDateBr(date: Date): string {
  return new Intl.DateTimeFormat(APP_LOCALE, {
    timeZone: APP_TIMEZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

export function formatDateTimeBr(date: Date): string {
  return new Intl.DateTimeFormat(APP_LOCALE, {
    timeZone: APP_TIMEZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}
