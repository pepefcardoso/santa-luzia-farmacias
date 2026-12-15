import { describe, expect, it } from "vitest";
import {
  extractSettingsTabFromHref,
  parseSettingsTab,
  resolveActiveSettingsTab,
  SETTINGS_TAB_IDS,
} from "./tabs";

describe("admin settings tabs (FX1)", () => {
  describe("parseSettingsTab", () => {
    it("FX1-1: accepts every valid TabId", () => {
      for (const tab of SETTINGS_TAB_IDS) {
        expect(parseSettingsTab(tab)).toBe(tab);
      }
    });

    it("FX1-1: picks first value when query param is an array", () => {
      expect(parseSettingsTab(["loja", "unidades"])).toBe("loja");
    });

    it("FX1-1: rejects invalid or unknown tab names", () => {
      expect(parseSettingsTab("legal")).toBeUndefined();
      expect(parseSettingsTab("notificacoes")).toBeUndefined();
      expect(parseSettingsTab("")).toBeUndefined();
      expect(parseSettingsTab(undefined)).toBeUndefined();
    });
  });

  describe("resolveActiveSettingsTab", () => {
    it("FX1-1: selects requested loja tab even when prontidao is first", () => {
      expect(
        resolveActiveSettingsTab("loja", ["prontidao", "loja", "unidades"]),
      ).toBe("loja");
    });

    it("FX1-1: falls back to first available tab when requested tab is unauthorized", () => {
      expect(
        resolveActiveSettingsTab("loja", ["unidades", "horarios"]),
      ).toBe("unidades");
    });

    it("FX1-1: falls back to first available tab when no tab is requested", () => {
      expect(
        resolveActiveSettingsTab(undefined, ["prontidao", "loja"]),
      ).toBe("prontidao");
    });

    it("FX1-1: defaults to unidades when availableTabIds is empty", () => {
      expect(resolveActiveSettingsTab(undefined, [])).toBe("unidades");
    });
  });

  describe("extractSettingsTabFromHref", () => {
    it("FX1-1: extracts valid tab from /admin/configuracoes deep links", () => {
      expect(extractSettingsTabFromHref("/admin/configuracoes?aba=loja")).toBe(
        "loja",
      );
      expect(
        extractSettingsTabFromHref("/admin/configuracoes?aba=unidades"),
      ).toBe("unidades");
    });

    it("FX1-1: returns undefined for other routes or unknown tabs", () => {
      expect(extractSettingsTabFromHref("/admin/produtos")).toBeUndefined();
      expect(
        extractSettingsTabFromHref("/admin/configuracoes?aba=legal"),
      ).toBeUndefined();
      expect(
        extractSettingsTabFromHref("/admin/configuracoes?aba=notificacoes"),
      ).toBeUndefined();
      expect(extractSettingsTabFromHref("/admin/configuracoes")).toBeUndefined();
    });
  });
});
