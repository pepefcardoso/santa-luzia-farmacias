"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

const REFRESH_INTERVAL_MS = 20_000;

/**
 * Refreshes the order tracking page every 20s ONLY while the tab is visible,
 * and stops completely once the order reaches a terminal status (F3a-02).
 */
export function OrderAutoRefreshClient({ isTerminal }: { isTerminal: boolean }) {
  const router = useRouter();

  useEffect(() => {
    if (isTerminal) return;

    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        router.refresh();
      }
    }, REFRESH_INTERVAL_MS);

    return () => {
      window.clearInterval(id);
    };
  }, [isTerminal, router]);

  return null;
}
