import { z } from "zod";

export const SETTINGS_TAB_IDS = [
  "prontidao",
  "loja",
  "unidades",
  "horarios",
  "estoque",
  "pedidos",
  "pagamentos",
  "entrega",
  "flags",
] as const;

export type SettingsTabId = (typeof SETTINGS_TAB_IDS)[number];

const settingsTabSchema = z.enum(SETTINGS_TAB_IDS);

export function parseSettingsTab(raw: unknown): SettingsTabId | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const parsed = settingsTabSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function resolveActiveSettingsTab(
  requested: SettingsTabId | undefined,
  availableTabIds: readonly SettingsTabId[],
): SettingsTabId {
  if (requested && availableTabIds.includes(requested)) {
    return requested;
  }
  return availableTabIds[0] ?? "unidades";
}

export function extractSettingsTabFromHref(
  href: string,
): SettingsTabId | undefined {
  try {
    const url = new URL(href, "http://localhost");
    if (url.pathname !== "/admin/configuracoes") {
      return undefined;
    }
    return parseSettingsTab(url.searchParams.get("aba") ?? undefined);
  } catch {
    return undefined;
  }
}
