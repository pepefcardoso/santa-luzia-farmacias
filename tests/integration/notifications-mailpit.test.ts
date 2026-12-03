import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isOk } from "@/lib/result";
import { sendEmail } from "@/modules/notifications/commands";

const mailpitUrl = process.env.MAILPIT_URL;
const hasMailpit = Boolean(mailpitUrl);

interface MailpitMessageSummary {
  ID: string;
  Subject: string;
  To: Array<{ Address: string }>;
}

interface MailpitMessagesResponse {
  messages: MailpitMessageSummary[];
}

interface MailpitMessageDetail {
  ID: string;
  Subject: string;
  Text: string;
  HTML: string;
}

describe.skipIf(!hasMailpit)(
  "F1-02 AC-3: transactional email via Mailpit (real SMTP)",
  () => {
    it("F1-02 AC-3: delivers email to Mailpit and contains expected action link", async () => {
      const token = `tok-${randomUUID()}`;
      const recipient = `mailpit-${token}@example.test`;
      const actionPath = `/conta/verificar-email?token=${token}`;

      const result = await sendEmail(
        {
          to: recipient,
          template: "auth.verify_email",
          data: {
            name: "Cliente Mailpit",
            actionPath,
            expiresInMinutes: 30,
          },
        },
        {
          baseUrl: "http://localhost:3000",
        },
      );

      expect(isOk(result)).toBe(true);

      const listRes = await fetch(
        `${mailpitUrl}/api/v1/search?query=${encodeURIComponent(recipient)}`,
      );
      expect(listRes.ok).toBe(true);

      const listJson = (await listRes.json()) as MailpitMessagesResponse;
      expect(listJson.messages.length).toBeGreaterThanOrEqual(1);

      const messageId = listJson.messages[0]!.ID;
      const detailRes = await fetch(`${mailpitUrl}/api/v1/message/${messageId}`);
      expect(detailRes.ok).toBe(true);

      const detail = (await detailRes.json()) as MailpitMessageDetail;
      const expectedLink = `http://localhost:3000${actionPath}`;

      expect(detail.Text).toContain(expectedLink);
      expect(detail.HTML).toContain(expectedLink);
      expect(detail.HTML).toContain("Farmácias Santa Luzia — Tubarão/SC");
    });
  },
);
