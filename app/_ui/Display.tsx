import Link from "next/link";
import type { ReactNode } from "react";

export type BadgeTone = "brand" | "neutral" | "danger" | "warning";

const BADGE_CLASSES: Record<BadgeTone, string> = {
  brand: "bg-brand-100 text-brand-900 border-brand-200",
  neutral: "bg-surface text-ink border-brand-200",
  danger: "bg-accent-100 text-accent-900 border-accent-200",
  warning: "bg-amber-100 text-amber-950 border-amber-300",
};

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: BadgeTone;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${BADGE_CLASSES[tone]}`}
    >
      {children}
    </span>
  );
}

export function Toast({
  tone = "brand",
  message,
}: {
  tone?: "brand" | "danger";
  message: string;
}) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={
        tone === "danger"
          ? "rounded-lg border border-accent-200 bg-accent-50 px-4 py-3 text-sm text-accent-900"
          : "rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-900"
      }
    >
      {message}
    </div>
  );
}

export function Table({
  caption,
  headers,
  children,
}: {
  caption: string;
  headers: readonly string[];
  children: ReactNode;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border border-brand-200 bg-white">
      <table className="min-w-full divide-y divide-brand-100 text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-surface text-xs font-semibold uppercase tracking-wide text-ink-muted">
          <tr>
            {headers.map((header) => (
              <th key={header} scope="col" className="px-4 py-3">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-brand-100 bg-white text-ink">
          {children}
        </tbody>
      </table>
    </div>
  );
}

export function Pagination({
  nextHref,
  hasMore,
  summary,
}: {
  nextHref?: string | null;
  hasMore: boolean;
  summary?: string;
}) {
  return (
    <nav
      aria-label="Paginação"
      className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-ink-muted"
    >
      <span>{summary ?? ""}</span>
      {hasMore && nextHref ? (
        <Link
          href={nextHref}
          className="inline-flex items-center rounded-lg border border-brand-200 bg-white px-4 py-2 text-sm font-semibold text-ink hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
        >
          Próxima página
        </Link>
      ) : null}
    </nav>
  );
}
