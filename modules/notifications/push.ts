import "server-only";
import { sendNotification, WebPushError } from "web-push";
import type { VapidConfig } from "./env";

export interface PushTargetSubscription {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface PushTransport {
  send(
    subscription: PushTargetSubscription,
    payloadJson: string,
    vapid: VapidConfig,
  ): Promise<void>;
}

/**
 * Default Web Push transport encapsulating `web-push` (F3a-08).
 * Never logs endpoints or subscription keys.
 */
export const webPushTransport: PushTransport = {
  async send(subscription, payloadJson, vapid) {
    await sendNotification(subscription, payloadJson, {
      TTL: 600,
      urgency: "high",
      vapidDetails: {
        subject: vapid.subject,
        publicKey: vapid.publicKey,
        privateKey: vapid.privateKey,
      },
    });
  },
};

export function getPushErrorStatusCode(error: unknown): number | null {
  if (error instanceof WebPushError) {
    return error.statusCode;
  }
  if (
    error &&
    typeof error === "object" &&
    "statusCode" in error &&
    typeof (error as { statusCode?: unknown }).statusCode === "number"
  ) {
    return (error as { statusCode: number }).statusCode;
  }
  return null;
}

/**
 * HTTP 404 (Not Found) or 410 (Gone) means the push subscription is permanently
 * expired/revoked by the browser push service and must be removed (F3a-08 AC-3).
 */
export function isSubscriptionGoneError(error: unknown): boolean {
  const status = getPushErrorStatusCode(error);
  return status === 404 || status === 410;
}
