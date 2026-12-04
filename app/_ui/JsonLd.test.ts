import { describe, expect, it } from "vitest";
import { serializeJsonLd } from "./JsonLd";

describe("F2-07 AC-6 & AC-17: JsonLd safe serialization", () => {
  it("F2-07 AC-17: escapes </script><script>alert(1)</script> so HTML is never broken", () => {
    const serialized = serializeJsonLd({
      "@context": "https://schema.org",
      "@type": "Product",
      name: "</script><script>alert(1)</script>",
    });

    expect(serialized).not.toContain("</script>");
    expect(serialized).not.toContain("<script>");
    expect(serialized).toContain("\\u003c/script>");
    const parsed = JSON.parse(serialized) as { name: string };
    expect(parsed.name).toBe("</script><script>alert(1)</script>");
  });
});
