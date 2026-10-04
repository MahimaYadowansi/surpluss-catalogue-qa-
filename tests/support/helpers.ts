// Shared helpers for the real-server tests (tests/api and e2e/). They sign in
// through the real login endpoint and read or prepare data in the REAL database
// (plain SQL via `pg`, because Playwright cannot load the app's generated Prisma
// client). Nothing is mocked.
import "dotenv/config";
import { Pool } from "pg";
import type { APIRequestContext, PlaywrightWorkerArgs } from "@playwright/test";

type Playwright = PlaywrightWorkerArgs["playwright"];

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

/** Run one SQL statement and return the rows. */
export async function sql<T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
  const result = await pool.query(text, values);
  return result.rows as T[];
}

const ACCOUNTS = {
  admin: { email: "admin@catalogue.test", password: "Admin#2026" },
  staff: { email: "staff@catalogue.test", password: "Staff#2026" },
} as const;

/** Prefix on every row these tests create, so cleanup can never touch seed data. */
export const TEST_PREFIX = "[API TEST]";

export function anonymous(playwright: Playwright, baseURL: string | undefined) {
  return playwright.request.newContext({ baseURL });
}

/** A request context signed in through the real login endpoint (cookie kept). */
export async function signedIn(
  playwright: Playwright,
  baseURL: string | undefined,
  role: keyof typeof ACCOUNTS,
): Promise<APIRequestContext> {
  const ctx = await playwright.request.newContext({ baseURL });
  const { csrfToken } = await (await ctx.get("/api/auth/csrf")).json();
  await ctx.post("/api/auth/callback/credentials", {
    form: { csrfToken, ...ACCOUNTS[role], json: "true" },
  });
  const session = await (await ctx.get("/api/auth/session")).json();
  if (session?.user?.role !== role) throw new Error(`Could not sign in as ${role}: ${JSON.stringify(session)}`);
  return ctx;
}

export type SellableProduct = { id: string; sku: string; name: string; moq: number; quantity: number };

/** An existing product that is ready to sell, so it can sit in any catalogue.
 * Products are only READ; catalogues and enquiries are created by the tests. */
export async function sellableProduct(): Promise<SellableProduct> {
  const [product] = await sql<SellableProduct>(
    `SELECT id, sku, name, moq, quantity FROM products
     WHERE archived_at IS NULL AND mrp IS NOT NULL AND offer_price IS NOT NULL
       AND quantity > 0 AND moq <= quantity
     ORDER BY sku LIMIT 1`,
  );
  if (!product) throw new Error("No sellable product in the database. Run npm run db:seed.");
  return product;
}

/** Several distinct sellable products (the browse step needs more than one card). */
export async function sellableProducts(count: number): Promise<SellableProduct[]> {
  const products = await sql<SellableProduct>(
    `SELECT id, sku, name, moq, quantity FROM products
     WHERE archived_at IS NULL AND mrp IS NOT NULL AND offer_price IS NOT NULL
       AND quantity > 0 AND moq <= quantity
     ORDER BY sku LIMIT $1`,
    [count],
  );
  if (products.length < count) throw new Error(`Need ${count} sellable products, found ${products.length}.`);
  return products;
}

export async function addListing(catalogueId: string, productId: string) {
  await sql(
    `INSERT INTO catalogue_listings (id, catalogue_id, product_id, updated_at)
     VALUES (gen_random_uuid(), $1, $2, now())`,
    [catalogueId, productId],
  );
}

/** Seeded catalogue slugs. Only READ through these; never write to them. */
export const SEED = {
  live: "premium-corporate-essentials",
  draft: "festive-overstock-2026",
  expired: "monsoon-clearance-2026",
};

export type SeedListing = { catalogueId: string; productId: string; sku: string; name: string; moq: number; quantity: number };

/** The first visible listing of a seeded catalogue (listing data has no public GET). */
export async function seedListing(slug: string): Promise<SeedListing> {
  const [row] = await sql<SeedListing>(
    `SELECT c.id AS "catalogueId", p.id AS "productId", p.sku, p.name, p.moq, p.quantity
     FROM catalogues c
     JOIN catalogue_listings l ON l.catalogue_id = c.id AND l.is_visible
     JOIN products p ON p.id = l.product_id
     WHERE c.slug = $1 ORDER BY l.display_order LIMIT 1`,
    [slug],
  );
  if (!row) throw new Error(`No visible listing in ${slug}. Run npm run db:seed.`);
  return row;
}

export type TempCatalogue = { id: string; slug: string; listingId: string };

/** A throwaway catalogue with one listing of `productId`. The tests build their
 * own live / draft / expired catalogues instead of relying on whatever state
 * manual testing left the seeded ones in. */
export async function createTempCatalogue(
  label: string,
  productId: string,
  opts: { status?: "draft" | "published"; expiresAt?: Date | null } = {},
): Promise<TempCatalogue> {
  const slug = `qa-api-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const [catalogue] = await sql<{ id: string }>(
    `INSERT INTO catalogues (id, name, slug, description, status, expires_at, updated_at)
     VALUES (gen_random_uuid(), $1, $2, 'temp', $3::catalogue_status, $4, now()) RETURNING id`,
    [`QA ${label}`, slug, opts.status ?? "draft", opts.expiresAt ?? null],
  );
  const [listing] = await sql<{ id: string }>(
    `INSERT INTO catalogue_listings (id, catalogue_id, product_id, updated_at)
     VALUES (gen_random_uuid(), $1, $2, now()) RETURNING id`,
    [catalogue.id, productId],
  );
  return { id: catalogue.id, slug, listingId: listing.id };
}

// ---- Real catalogues, found through the API ---------------------------------

export type ApiCatalogue = { id: string; name: string; slug: string; status: "draft" | "published" | "expired" };

/** Every real catalogue, discovered through the admin search API (it returns at
 * most 5 per query, so a few common letters are merged). */
export async function apiCatalogues(admin: APIRequestContext): Promise<ApiCatalogue[]> {
  const found = new Map<string, ApiCatalogue>();
  for (const q of ["a", "e", "i", "o", "s"]) {
    const response = await admin.get(`/api/admin/search?q=${q}`);
    const { catalogues } = (await response.json()) as { catalogues: ApiCatalogue[] };
    for (const catalogue of catalogues) found.set(catalogue.id, catalogue);
  }
  return [...found.values()];
}

/** A catalogue's full editable record as the API returns it. */
export async function apiCatalogueDetail(admin: APIRequestContext, id: string) {
  const response = await admin.get(`/api/admin/catalogues/${id}`);
  if (response.status() !== 200) throw new Error(`GET catalogue ${id} -> ${response.status()}`);
  return (await response.json()) as {
    id: string; name: string; slug: string; description: string; category: string;
    notifyNumber: string; status: string; validUntil: string | null; banners: unknown[];
    products: number;
  };
}

/** Removes ONLY the given throwaway catalogues and what hangs off them. Scoped by
 * id (not by slug prefix) because spec files run in parallel workers and one
 * file's cleanup must never delete another file's fixtures. */
export async function cleanupTestData(catalogueIds: string[]) {
  if (!catalogueIds.length) return;
  await sql(`DELETE FROM enquiries WHERE catalogue_id = ANY($1::uuid[])`, [catalogueIds]);
  await sql(`DELETE FROM catalogue_listings WHERE catalogue_id = ANY($1::uuid[])`, [catalogueIds]);
  await sql(`DELETE FROM catalogues WHERE id = ANY($1::uuid[])`, [catalogueIds]);
}
