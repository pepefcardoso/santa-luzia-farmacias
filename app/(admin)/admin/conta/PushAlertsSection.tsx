"use client";

import { useEffect, useState } from "react";
import { Button, Toast } from "@/app/_ui";
import type { StaffPushStatusDto } from "@/modules/notifications/dto";
import { subscribePushAction, unsubscribePushAction } from "./actions";

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

type BrowserPushState =
  | "checking"
  | "unsupported"
  | "denied"
  | "subscribed"
  | "unsubscribed";

export function PushAlertsSection({
  pushStatus,
}: {
  pushStatus: StaffPushStatusDto;
}) {
  const [browserState, setBrowserState] =
    useState<BrowserPushState>("checking");
  const [activeCount, setActiveCount] = useState(
    pushStatus.activeSubscriptionsCount,
  );
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: "brand" | "danger";
    message: string;
  } | null>(null);

  useEffect(() => {
    if (!pushStatus.configured) {
      return;
    }

    let cancelled = false;

    async function inspectBrowserPush() {
      if (
        typeof window === "undefined" ||
        !("serviceWorker" in navigator) ||
        !("PushManager" in window) ||
        !("Notification" in window)
      ) {
        if (!cancelled) setBrowserState("unsupported");
        return;
      }

      if (Notification.permission === "denied") {
        if (!cancelled) setBrowserState("denied");
        return;
      }

      try {
        const registration =
          await navigator.serviceWorker.getRegistration("/admin/");
        const existing = await registration?.pushManager.getSubscription();
        if (!cancelled) {
          setBrowserState(existing ? "subscribed" : "unsubscribed");
        }
      } catch {
        if (!cancelled) setBrowserState("unsubscribed");
      }
    }

    void inspectBrowserPush();
    return () => {
      cancelled = true;
    };
  }, [pushStatus.configured]);

  if (!pushStatus.configured || !pushStatus.vapidPublicKey) {
    return null;
  }

  const vapidPublicKey = pushStatus.vapidPublicKey;

  async function handleEnable() {
    setBusy(true);
    setFeedback(null);
    try {
      if (
        !("serviceWorker" in navigator) ||
        !("PushManager" in window) ||
        !("Notification" in window)
      ) {
        setBrowserState("unsupported");
        setFeedback({
          tone: "danger",
          message: "Este navegador não suporta alertas push.",
        });
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setBrowserState(permission === "denied" ? "denied" : "unsubscribed");
        setFeedback({
          tone: "danger",
          message:
            permission === "denied"
              ? "Permissão de notificações bloqueada no navegador. Libere nas configurações do site para ativar."
              : "Permissão de notificações não concedida.",
        });
        return;
      }

      const registration = await navigator.serviceWorker.register("/sw.js", {
        scope: "/admin/",
        updateViaCache: "none",
      });
      await navigator.serviceWorker.ready;

      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
        });
      }

      const json = subscription.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        setFeedback({
          tone: "danger",
          message: "Não foi possível obter as chaves da assinatura do navegador.",
        });
        return;
      }

      const result = await subscribePushAction({
        endpoint: json.endpoint,
        keys: {
          p256dh: json.keys.p256dh,
          auth: json.keys.auth,
        },
      });

      if (result.ok) {
        setBrowserState("subscribed");
        setActiveCount(result.value.activeSubscriptionsCount);
        setFeedback({ tone: "brand", message: result.value.message });
      } else {
        setFeedback({ tone: "danger", message: result.error.message });
      }
    } catch {
      setFeedback({
        tone: "danger",
        message: "Não foi possível ativar os alertas push neste dispositivo.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDisable() {
    setBusy(true);
    setFeedback(null);
    try {
      let endpoint: string | undefined;
      if ("serviceWorker" in navigator) {
        const registration =
          await navigator.serviceWorker.getRegistration("/admin/");
        const existing = await registration?.pushManager.getSubscription();
        if (existing) {
          endpoint = existing.endpoint;
          await existing.unsubscribe();
        }
      }

      const result = await unsubscribePushAction(
        endpoint ? { endpoint } : {},
      );

      if (result.ok) {
        setBrowserState("unsubscribed");
        setActiveCount(result.value.activeSubscriptionsCount);
        setFeedback({ tone: "brand", message: result.value.message });
      } else {
        setFeedback({ tone: "danger", message: result.error.message });
      }
    } catch {
      setFeedback({
        tone: "danger",
        message: "Não foi possível desativar os alertas push.",
      });
    } finally {
      setBusy(false);
    }
  }

  const statusLabel = (() => {
    switch (browserState) {
      case "checking":
        return "Verificando suporte do navegador...";
      case "unsupported":
        return "Não suportado neste navegador";
      case "denied":
        return "Permissão bloqueada no navegador";
      case "subscribed":
        return "Ativo neste dispositivo";
      case "unsubscribed":
        return activeCount > 0
          ? "Inativo neste dispositivo (ativo em outro dispositivo)"
          : "Desativado";
    }
  })();

  return (
    <section
      aria-labelledby="push-alerts-heading"
      data-testid="push-alerts-section"
      className="rounded-xl border border-brand-200 bg-white p-5 shadow-sm lg:col-span-2"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2
            id="push-alerts-heading"
            className="font-display text-lg font-bold text-ink"
          >
            Alertas push de novos pedidos
          </h2>
          <p className="mt-1 text-xs text-ink-muted">
            Receba um aviso no dispositivo quando entrar um novo pedido na sua
            unidade, mesmo com o painel fechado. A notificação exibe apenas o
            número do pedido e o nome da unidade.
          </p>
        </div>
        <span className="rounded-full bg-brand-50 px-3 py-1 text-xs font-medium text-brand-900 ring-1 ring-brand-200">
          {statusLabel}
        </span>
      </div>

      <p className="mt-3 text-xs text-ink-muted">
        Dispositivos registrados na sua conta:{" "}
        <strong className="text-ink">
          {activeCount} de {pushStatus.maxSubscriptions}
        </strong>
        .
      </p>

      {feedback ? (
        <div className="mt-3">
          <Toast tone={feedback.tone} message={feedback.message} />
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-3">
        <Button
          type="button"
          onClick={handleEnable}
          disabled={
            busy ||
            browserState === "unsupported" ||
            browserState === "denied" ||
            browserState === "subscribed"
          }
        >
          {busy ? "Processando..." : "Ativar alertas push"}
        </Button>

        {(browserState === "subscribed" || activeCount > 0) ? (
          <Button
            type="button"
            variant="secondary"
            onClick={handleDisable}
            disabled={busy}
          >
            Desativar alertas push
          </Button>
        ) : null}
      </div>

      <div className="mt-4 rounded-lg border border-brand-100 bg-brand-50/50 p-3 text-xs text-ink-muted">
        <p className="font-semibold text-ink">Como ativar no celular e computador</p>
        <ul className="mt-1.5 list-disc space-y-1 pl-4">
          <li>
            <strong>Android e computador (Chrome, Edge, Firefox):</strong> clique
            em &ldquo;Ativar alertas push&rdquo; e permita as notificações quando
            o navegador solicitar.
          </li>
          <li>
            <strong>iPhone e iPad (iOS/iPadOS):</strong> é obrigatório primeiro
            instalar o painel na tela inicial pelo Safari (toque em{" "}
            <strong>Compartilhar → Adicionar à Tela de Início</strong>), abrir o
            app instalado pela tela inicial e então ativar os alertas nesta tela.
          </li>
        </ul>
      </div>
    </section>
  );
}
