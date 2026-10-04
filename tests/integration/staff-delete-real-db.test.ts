import { afterAll, describe, expect, it, vi } from "vitest";

// Only the login and the cache refresh are faked. The database is REAL, so this
// proves the delete actually happens, not just that a mock was called.
const authMock = vi.fn();
vi.mock("@/auth", () => ({ auth: () => authMock(), signOut: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { deleteCatalogue } from "@/app/admin/actions";
import { getPrisma } from "@/lib/prisma";

const prisma = getPrisma();
const slug = `qa-temp-staff-delete-${Date.now()}`;
let catalogueId: string | undefined;

afterAll(async () => {
  // Clean up only if the action did not already remove our throwaway row.
  if (catalogueId) await prisma.catalogue.deleteMany({ where: { id: catalogueId } });
  await prisma.$disconnect();
});

describe("staff vs delete catalogue, against the real database", () => {
  it.fails("[BUG-2] a STAFF user must not be able to delete a catalogue", async () => {
    // A throwaway catalogue: the seeded ones are never touched.
    const created = await prisma.catalogue.create({
      data: { name: "QA temp - delete me", slug, description: "temporary" },
      select: { id: true },
    });
    catalogueId = created.id;

    authMock.mockResolvedValue({
      user: { id: "staff-user", email: "staff@catalogue.test", role: "staff" },
    });

    await deleteCatalogue(created.id);

    const stillThere = await prisma.catalogue.findUnique({ where: { id: created.id } });
    expect(stillThere).not.toBeNull();
  });
});
