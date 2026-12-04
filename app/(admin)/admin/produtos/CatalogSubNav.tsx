import Link from "next/link";

const ITEMS = [
  { href: "/admin/produtos", label: "Produtos", scope: "always" },
  { href: "/admin/categorias", label: "Categorias", scope: "taxonomy" },
  { href: "/admin/marcas", label: "Marcas", scope: "taxonomy" },
  { href: "/admin/produtos/importar", label: "Importar CSV", scope: "import" },
  {
    href: "/admin/produtos/quarentena",
    label: "Quarentena",
    scope: "quarantine",
  },
] as const;

export function CatalogSubNav({
  currentPath,
  canManageTaxonomy,
  canImport = canManageTaxonomy,
  canApproveQuarantine = false,
}: {
  currentPath: string;
  canManageTaxonomy: boolean;
  canImport?: boolean;
  canApproveQuarantine?: boolean;
}) {
  const visible = ITEMS.filter((item) => {
    if (item.scope === "always") return true;
    if (item.scope === "taxonomy") return canManageTaxonomy;
    if (item.scope === "import") return canImport;
    if (item.scope === "quarantine") return canApproveQuarantine;
    return false;
  });

  return (
    <nav
      aria-label="Seções do catálogo"
      className="flex flex-wrap gap-2 border-b border-brand-200 pb-3"
    >
      {visible.map((item) => {
        const active =
          currentPath === item.href ||
          (item.href === "/admin/produtos" &&
            currentPath.startsWith("/admin/produtos") &&
            !currentPath.startsWith("/admin/produtos/importar") &&
            !currentPath.startsWith("/admin/produtos/quarentena"));
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={`rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors ${
              active
                ? "bg-brand-700 text-white"
                : "bg-white text-ink hover:bg-brand-50"
            }`}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
