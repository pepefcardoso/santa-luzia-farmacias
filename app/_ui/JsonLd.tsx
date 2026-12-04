/**
 * Serializes a JSON-LD object safely for inline `<script type="application/ld+json">`,
 * escaping `<` as `\u003c` so untrusted text (e.g. `</script>`) can never break out of the tag (F2-07 AC-6, AC-17).
 */
export function serializeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return (
    <script
      type="application/ld+json"
      // eslint-disable-next-line react/no-danger -- Safe JSON-LD with `<` escaped as `\u003c` (AGENTS.md exception)
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  );
}
