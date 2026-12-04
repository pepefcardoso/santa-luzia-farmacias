import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildLegalSitemapEntries } from "@/app/sitemap";
import {
  ADMIN_UNIT_COOKIE_NAME,
  APP_COOKIES_CATALOG,
  CUSTOMER_COOKIE_PREFIX,
  ORDER_ACCESS_COOKIE_NAME,
  STAFF_COOKIE_PREFIX,
  STORE_UNIT_COOKIE_NAME,
} from "@/lib/auth-constants";
import {
  isLegalDocumentIndexable,
  LEGAL_DOCUMENTS,
  type LegalDocumentKey,
  type LegalDocumentMeta,
} from "@/lib/legal-documents";
import type { PublicStoreLegalInfoDto } from "@/modules/settings/dto";
import { metadata as privacyMetadata } from "../../privacidade/page";
import { metadata as termsMetadata } from "../../termos/page";
import { metadata as returnsMetadata } from "../../trocas-e-devolucoes/page";
import { AboutStoreContent } from "./about-store";
import { PrivacyContent } from "./privacy";
import { ReturnsContent } from "./returns";
import { TermsContent } from "./terms";

const SAMPLE_LEGAL: PublicStoreLegalInfoDto = {
  legalName: "Farmácia Santa Luzia Ltda",
  cnpj: "11.222.333/0001-81",
  afe: "AFE-9.87654-3",
  sanitaryLicense: "ALV-2026-001",
  rtName: "Dra. Maria Silva",
  rtCrf: "CRF-SC 12345",
  dpoEmail: "privacidade@santaluzia.test",
  termsVersion: "1.0",
  privacyVersion: "1.0",
  returnsVersion: "1.0",
  units: [
    {
      id: "00000000-0000-4000-8000-000000000001",
      slug: "centro",
      name: "Unidade Centro",
      shortName: "Centro",
      addressLine: "Rua Exemplo, 100",
      neighborhood: "Centro",
      city: "Tubarão",
      state: "SC",
      cep: "88701-000",
      phone: "(48) 3622-0000",
      whatsapp: "(48) 99999-0000",
      email: "centro@santaluzia.test",
    },
  ],
};

describe("F2-08 Legal pages, cookie table, and indexing rules", () => {
  it("F2-08 AC-9: every cookie defined in auth-constants and unit selector appears in APP_COOKIES_CATALOG and PrivacyContent", () => {
    const expectedPrefixesOrNames = [
      CUSTOMER_COOKIE_PREFIX,
      STAFF_COOKIE_PREFIX,
      STORE_UNIT_COOKIE_NAME,
      ORDER_ACCESS_COOKIE_NAME,
      ADMIN_UNIT_COOKIE_NAME,
    ];

    const catalogNames = APP_COOKIES_CATALOG.map((c) => c.name);
    for (const expected of expectedPrefixesOrNames) {
      expect(
        catalogNames.some((n) => n === expected || n.startsWith(`${expected}.`)),
      ).toBe(true);
    }

    const html = renderToStaticMarkup(
      createElement(PrivacyContent, { legal: SAMPLE_LEGAL }),
    );
    for (const cookie of APP_COOKIES_CATALOG) {
      expect(html).toContain(cookie.name);
      expect(html).toContain(cookie.purpose);
    }
  });

  it("F2-08 AC-3: legal components render legalName, CNPJ, RT, CRF, AFE, sanitary license, and DPO from DB DTO", () => {
    const privacyHtml = renderToStaticMarkup(
      createElement(PrivacyContent, { legal: SAMPLE_LEGAL }),
    );
    expect(privacyHtml).toContain("Farmácia Santa Luzia Ltda");
    expect(privacyHtml).toContain("11.222.333/0001-81");
    expect(privacyHtml).toContain("privacidade@santaluzia.test");

    const termsHtml = renderToStaticMarkup(
      createElement(TermsContent, { legal: SAMPLE_LEGAL }),
    );
    expect(termsHtml).toContain("Farmácia Santa Luzia Ltda");
    expect(termsHtml).toContain("11.222.333/0001-81");
    expect(termsHtml).toContain("Dra. Maria Silva");
    expect(termsHtml).toContain("CRF-SC 12345");

    const returnsHtml = renderToStaticMarkup(
      createElement(ReturnsContent, { legal: SAMPLE_LEGAL }),
    );
    expect(returnsHtml).toContain("Farmácia Santa Luzia Ltda");
    expect(returnsHtml).toContain("11.222.333/0001-81");

    const aboutHtml = renderToStaticMarkup(
      createElement(AboutStoreContent, { legal: SAMPLE_LEGAL }),
    );
    expect(aboutHtml).toContain("Farmácia Santa Luzia Ltda");
    expect(aboutHtml).toContain("11.222.333/0001-81");
    expect(aboutHtml).toContain("Dra. Maria Silva");
    expect(aboutHtml).toContain("CRF-SC 12345");
    expect(aboutHtml).toContain("AFE-9.87654-3");
    expect(aboutHtml).toContain("ALV-2026-001");
    expect(aboutHtml).toContain("Unidade Centro");
  });

  it("F2-08 AC-4 & AC-11: draft or placeholder legal pages are noindex and excluded from sitemap; approved pages are included", () => {
    expect(
      isLegalDocumentIndexable({ status: "draft", hasPlaceholders: false }),
    ).toBe(false);
    expect(
      isLegalDocumentIndexable({ status: "approved", hasPlaceholders: true }),
    ).toBe(false);
    expect(
      isLegalDocumentIndexable({ status: "approved", hasPlaceholders: false }),
    ).toBe(true);

    expect(privacyMetadata.robots).toMatchObject({ index: false });
    expect(termsMetadata.robots).toMatchObject({ index: false });
    expect(returnsMetadata.robots).toMatchObject({ index: false });

    const draftEntries = buildLegalSitemapEntries(
      "https://santaluzia.test",
      LEGAL_DOCUMENTS,
      false,
    );
    expect(draftEntries).toHaveLength(0);

    const approvedDocs: Record<LegalDocumentKey, LegalDocumentMeta> = {
      terms: {
        ...LEGAL_DOCUMENTS.terms,
        status: "approved",
        hasPlaceholders: false,
      },
      privacy: {
        ...LEGAL_DOCUMENTS.privacy,
        status: "approved",
        hasPlaceholders: false,
      },
      returns: {
        ...LEGAL_DOCUMENTS.returns,
        status: "draft",
        hasPlaceholders: true,
      },
    };
    const mixedEntries = buildLegalSitemapEntries(
      "https://santaluzia.test",
      approvedDocs,
      true,
    );
    const urls = mixedEntries.map((e) => e.url);
    expect(urls).toContain("https://santaluzia.test/termos");
    expect(urls).toContain("https://santaluzia.test/privacidade");
    expect(urls).toContain("https://santaluzia.test/sobre-a-loja-online");
    expect(urls).not.toContain("https://santaluzia.test/trocas-e-devolucoes");
  });
});
