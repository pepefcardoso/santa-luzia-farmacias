import type { MetadataRoute } from "next";
import {
  isLegalDocumentIndexable,
  LEGAL_DOCUMENT_KEYS,
  LEGAL_DOCUMENTS,
  type LegalDocumentKey,
  type LegalDocumentMeta,
} from "@/lib/legal-documents";
import { getBaseUrl } from "@/lib/url";
import { listPublicSitemapData } from "@/modules/catalog/queries";
import { getSetting } from "@/modules/settings/queries";

// Queries database dynamically so `pnpm build` passes without DATABASE_URL (F2-07 AC-11)
export const dynamic = "force-dynamic";

export function buildLegalSitemapEntries(
  baseUrl: string,
  docs: Record<LegalDocumentKey, LegalDocumentMeta> = LEGAL_DOCUMENTS,
  storeEnabled = false,
): MetadataRoute.Sitemap {
  const legalEntries: MetadataRoute.Sitemap = [];

  for (const key of LEGAL_DOCUMENT_KEYS) {
    const doc = docs[key];
    if (isLegalDocumentIndexable(doc)) {
      legalEntries.push({
        url: `${baseUrl}${doc.route}`,
        lastModified: new Date(),
        changeFrequency: "monthly",
        priority: 0.4,
      });
    }
  }

  if (storeEnabled) {
    legalEntries.push({
      url: `${baseUrl}/sobre-a-loja-online`,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.5,
    });
  }

  return legalEntries;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = getBaseUrl();
  const entries: MetadataRoute.Sitemap = [
    {
      url: baseUrl,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 1,
    },
  ];

  let storeEnabled = false;
  let indexingEnabled = false;
  try {
    [storeEnabled, indexingEnabled] = await Promise.all([
      getSetting("store.enabled", { fresh: true }),
      getSetting("store.indexingEnabled", { fresh: true }),
    ]);
  } catch {
    // Graceful fallback if DB is unreachable (fail closed: no store URLs)
  }

  entries.push(...buildLegalSitemapEntries(baseUrl, LEGAL_DOCUMENTS, storeEnabled));

  // FX5: during the closed pilot (`store.indexingEnabled = false`) no store catalog URL is listed.
  if (!storeEnabled || !indexingEnabled) {
    return entries;
  }

  try {
    const data = await listPublicSitemapData();
    entries.push({
      url: `${baseUrl}/produtos`,
      lastModified: new Date(),
      changeFrequency: "daily",
      priority: 0.9,
    });

    for (const cat of data.categories) {
      entries.push({
        url: `${baseUrl}/produtos/c/${cat.slug}`,
        lastModified: new Date(cat.updatedAt),
        changeFrequency: "weekly",
        priority: 0.8,
      });
    }

    for (const prod of data.products) {
      entries.push({
        url: `${baseUrl}/produtos/${prod.slug}`,
        lastModified: new Date(prod.updatedAt),
        changeFrequency: "daily",
        priority: 0.7,
      });
    }
  } catch {
    // Graceful fallback if DB is unreachable
  }

  return entries;
}
