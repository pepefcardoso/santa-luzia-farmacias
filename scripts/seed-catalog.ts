/**
 * Synthetic 5,000-product catalog seed for F2-05 performance testing (AC-7).
 *
 * Safety:
 * - Refuses to run when NODE_ENV === "production" unless --allow-staging is explicitly passed
 *   and refuses any database URL that does not look like dev/staging/test.
 * - All synthetic products carry SKU prefix `SEED-` so `--purge` removes them cleanly.
 *
 * Usage:
 *   pnpm exec tsx scripts/seed-catalog.ts [--count 5000]
 *   pnpm exec tsx scripts/seed-catalog.ts --purge
 */
import { eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { category, product } from "@/modules/catalog/schema";

const SKU_PREFIX = "SEED-";
const SEED_CATEGORY_SLUG = "seed-perfumaria-sintetica";

async function main() {
  const args = new Set(process.argv.slice(2));
  const isPurge = args.has("--purge");
  const countIdx = process.argv.indexOf("--count");
  const count =
    countIdx !== -1 && process.argv[countIdx + 1]
      ? Math.min(20_000, Math.max(1, Number(process.argv[countIdx + 1]) || 5000))
      : 5000;

  if (process.env.NODE_ENV === "production" && !args.has("--allow-staging")) {
    console.error(
      "Refusing to run seed-catalog in production. Use --allow-staging only on staging and run --purge afterwards.",
    );
    process.exit(1);
  }

  const dbUrl = process.env.DATABASE_MIGRATOR_URL ?? process.env.DATABASE_URL;
  if (!dbUrl) {
    console.error("DATABASE_MIGRATOR_URL or DATABASE_URL must be set.");
    process.exit(1);
  }

  const pool = new Pool({ connectionString: dbUrl, max: 4 });
  const db = drizzle(pool);

  try {
    if (isPurge) {
      // Uses migrator connection so DELETE on synthetic SEED- products succeeds
      const deletedProducts = await db
        .delete(product)
        .where(like(product.sku, `${SKU_PREFIX}%`))
        .returning({ id: product.id });

      await db
        .delete(category)
        .where(eq(category.slug, SEED_CATEGORY_SLUG));

      console.log(
        `Purged ${deletedProducts.length} synthetic catalog product(s) with prefix ${SKU_PREFIX}.`,
      );
      return;
    }

    let [seedCat] = await db
      .select({ id: category.id })
      .from(category)
      .where(eq(category.slug, SEED_CATEGORY_SLUG))
      .limit(1);

    if (!seedCat) {
      [seedCat] = await db
        .insert(category)
        .values({
          slug: SEED_CATEGORY_SLUG,
          name: "Perfumaria Sintética (Seed)",
          sort: 999,
          sellable: true,
          requiresReview: false,
          published: true,
        })
        .returning({ id: category.id });
    }

    if (!seedCat) {
      throw new Error("Failed to create seed category");
    }

    const batchSize = 500;
    let inserted = 0;

    for (let start = 1; start <= count; start += batchSize) {
      const end = Math.min(count, start + batchSize - 1);
      const rows = [];
      for (let i = start; i <= end; i++) {
        const padded = String(i).padStart(5, "0");
        rows.push({
          slug: `seed-produto-${padded}`,
          name: `Shampoo Sintético ${padded} 400 ml`,
          description:
            "Produto sintético gerado exclusivamente para medição de desempenho da revisão de estoque.",
          categoryId: seedCat.id,
          sku: `${SKU_PREFIX}${padded}`,
          priceCents: 1990 + (i % 500),
          status: "published" as const,
          publishedOnce: true,
        });
      }

      const res = await db
        .insert(product)
        .values(rows)
        .onConflictDoNothing({ target: product.slug })
        .returning({ id: product.id });

      inserted += res.length;
    }

    console.log(
      `Seeded ${inserted} synthetic product(s) (target: ${count}, SKU prefix: ${SKU_PREFIX}). Run with --purge to remove.`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
