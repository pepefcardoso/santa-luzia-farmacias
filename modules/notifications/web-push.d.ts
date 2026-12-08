declare module "web-push" {
  export interface PushSubscriptionData {
    endpoint: string;
    keys: {
      p256dh: string;
      auth: string;
    };
  }

  export interface VapidDetails {
    subject: string;
    publicKey: string;
    privateKey: string;
  }

  export interface SendNotificationOptions {
    TTL?: number;
    vapidDetails?: VapidDetails;
    urgency?: "very-low" | "low" | "normal" | "high";
    topic?: string;
  }

  export interface SendResult {
    statusCode: number;
    body: string;
    headers: Record<string, string>;
  }

  export class WebPushError extends Error {
    readonly statusCode: number;
    readonly headers: Record<string, string>;
    readonly body: string;
    readonly endpoint: string;
  }

  export function sendNotification(
    subscription: PushSubscriptionData,
    payload?: string | Buffer | null,
    options?: SendNotificationOptions,
  ): Promise<SendResult>;

  export function generateVAPIDKeys(): {
    publicKey: string;
    privateKey: string;
  };
}
