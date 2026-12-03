import Link from "next/link";
import type { ReactNode } from "react";
import { Badge } from "@/app/_ui";
import type { ActiveAdminUnitDto, StaffActor } from "@/modules/identity/dto";
import { getCapabilities } from "@/modules/identity/queries";
import { getAdminNavItems } from "./nav";
import { StaffSignOutButton } from "./StaffSignOutButton";
import { UnitSwitcher } from "./UnitSwitcher";

const ROLE_LABELS: Record<StaffActor["role"], string> = {
  attendant: "Atendente",
  pharmacist: "Farmacêutico",
  manager: "Gerente",
  admin: "Administrador",
};

export function AdminShell({
  actor,
  unitState,
  currentPath,
  children,
}: {
  actor: StaffActor;
  unitState: ActiveAdminUnitDto;
  currentPath: string;
  children: ReactNode;
}) {
  const navItems = getAdminNavItems(getCapabilities(actor));
  const implementedItems = navItems.filter((item) => item.implemented);

  return (
    <div className="min-h-screen bg-surface text-ink">
      <a
        href="#admin-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-brand-700 focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
      >
        Pular para o conteúdo
      </a>

      <header className="sticky top-0 z-30 border-b border-brand-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <Link
              href="/admin"
              className="font-display text-base font-bold text-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
            >
              Santa Luzia · Admin
            </Link>
            <Badge tone="brand">{ROLE_LABELS[actor.role]}</Badge>
          </div>

          <div className="flex items-center gap-3">
            <UnitSwitcher unitState={unitState} />
            <span className="hidden text-sm font-medium text-ink-muted sm:inline">
              {actor.name}
            </span>
            <StaffSignOutButton variant="link" />
          </div>
        </div>

        <nav
          aria-label="Navegação principal"
          className="hidden border-t border-brand-100 bg-white md:block"
        >
          <ul className="mx-auto flex max-w-6xl items-center gap-1 px-4 py-1.5">
            {navItems.map((item) => {
              const isActive = item.implemented && currentPath === item.href;
              return (
                <li key={item.id}>
                  {item.implemented ? (
                    <Link
                      href={item.href}
                      aria-current={isActive ? "page" : undefined}
                      className={`inline-flex items-center rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700 ${
                        isActive
                          ? "bg-brand-100 text-brand-900"
                          : "text-ink-muted hover:bg-brand-50 hover:text-ink"
                      }`}
                    >
                      {item.label}
                    </Link>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm text-ink-muted/70">
                      {item.label}
                      <span className="text-[10px] font-semibold uppercase">
                        Em breve
                      </span>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </nav>
      </header>

      <main
        id="admin-content"
        tabIndex={-1}
        className="mx-auto max-w-6xl px-4 py-6 pb-24 md:pb-10"
      >
        {children}
      </main>

      <nav
        aria-label="Navegação móvel"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-brand-200 bg-white md:hidden"
      >
        <ul className="flex items-center justify-around px-2 py-2">
          {implementedItems.map((item) => {
            const isActive = currentPath === item.href;
            return (
              <li key={item.id}>
                <Link
                  href={item.href}
                  aria-current={isActive ? "page" : undefined}
                  className={`inline-flex flex-col items-center rounded-lg px-3 py-1.5 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700 ${
                    isActive
                      ? "bg-brand-100 text-brand-900"
                      : "text-ink-muted hover:text-ink"
                  }`}
                >
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
