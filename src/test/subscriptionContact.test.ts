import { describe, it, expect } from "vitest";
import { normalisePhone, phoneSpellings } from "../../supabase/functions/manage-subscription/contact";

describe("subscription phone filter values", () => {
  it.each(["0712345678", "+254712345678", "254712345678", "712345678", "0712 345-678"])(
    "preserves legitimate lookup for %s", (value) => {
      expect(normalisePhone(value)).toBe("+254712345678");
    },
  );
  it.each(["0712345678,phone.not.is.null", "0712345678),is_active.eq.true", "*", "0712", "0712345678901", "(phone.eq.0712345678)"])(
    "rejects invalid or injected lookup %s", (value) => {
      expect(normalisePhone(value)).toBeNull();
    },
  );
  it("keeps legacy stored phone spellings as separate query values", () => {
    expect(phoneSpellings("+254712345678")).toEqual([
      "+254712345678", "254712345678", "0712345678", "712345678",
    ]);
  });
  it("refuses to construct query values from unvalidated filter text", () => {
    expect(() => phoneSpellings("+254712345678,phone.not.is.null")).toThrow("Invalid canonical phone");
  });
});
