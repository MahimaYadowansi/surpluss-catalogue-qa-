import { describe, expect, it } from "vitest";
import { effectiveStatus } from "@/lib/catalogue-status";
import { parseNumber } from "@/lib/import-mapping";
import { discountPercent } from "@/lib/pricing";

const HOUR = 60 * 60 * 1000;

describe("effectiveStatus (catalogue lifecycle shown in admin)", () => {
  it.fails("[BUG-6] shows a published catalogue with a FUTURE validity date as published", () => {
    const expiresAt = new Date(Date.now() + 24 * HOUR);
    expect(effectiveStatus("published", expiresAt)).toBe("published");
  });

  it.fails("[BUG-6] shows a published catalogue whose validity date has PASSED as expired", () => {
    const expiresAt = new Date(Date.now() - 24 * HOUR);
    expect(effectiveStatus("published", expiresAt)).toBe("expired");
  });

  it("shows a published catalogue with no validity date as published", () => {
    expect(effectiveStatus("published", null)).toBe("published");
  });

  it("shows a draft as draft regardless of date", () => {
    expect(effectiveStatus("draft", new Date(Date.now() + HOUR))).toBe("draft");
  });
});

describe("parseNumber (import price parsing)", () => {
  it("parses a plain number", () => {
    expect(parseNumber("2499")).toBe(2499);
  });

  it("parses Indian grouping with a rupee sign", () => {
    expect(parseNumber("₹1,20,000")).toBe(120000);
  });

  it.fails("[BUG-9] parses a price with a unit suffix, as seller sheets write it", () => {
    expect(parseNumber("₹1,20,000 / piece")).toBe(120000);
  });

  it("returns null for blank input", () => {
    expect(parseNumber("")).toBeNull();
  });
});

describe("discountPercent", () => {
  it("computes the discount off MRP", () => {
    expect(discountPercent({ priceOnRequest: false, mrp: 1000, offerPrice: 750 })).toBe(25);
  });

  it("is 0 when price is on request", () => {
    expect(discountPercent({ priceOnRequest: true, mrp: 1000, offerPrice: 750 })).toBe(0);
  });
});
