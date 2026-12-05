"use client";

import { useState, useTransition } from "react";
import { Button, FormField, Input, Select, Toast } from "@/app/_ui";
import { submitPublicPrivacyRequestAction } from "./actions";

export function PublicPrivacyRequestForm() {
  const [email, setEmail] = useState("");
  const [type, setType] = useState<"export" | "erasure">("export");
  const [status, setStatus] = useState<{
    tone: "brand" | "danger";
    message: string;
  } | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus(null);
    startTransition(async () => {
      const res = await submitPublicPrivacyRequestAction({ email, type });
      if (res.ok) {
        setStatus({ tone: "brand", message: res.value.message });
        setEmail("");
      } else {
        setStatus({ tone: "danger", message: res.error.message });
      }
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-5 rounded-xl border border-brand-200 bg-white p-5 shadow-sm"
      noValidate
    >
      <FormField
        id="privacy-request-email"
        label="E-mail utilizado nas compras ou cadastro"
      >
        <Input
          id="privacy-request-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="voce@exemplo.com.br"
          className="min-h-11"
        />
      </FormField>

      <FormField
        id="privacy-request-type"
        label="Tipo de solicitação (LGPD)"
      >
        <Select
          id="privacy-request-type"
          name="type"
          value={type}
          onChange={(e) =>
            setType(e.target.value === "erasure" ? "erasure" : "export")
          }
          className="min-h-11"
        >
          <option value="export">
            Exportar meus dados pessoais (cópia em JSON)
          </option>
          <option value="erasure">
            Excluir / anonimizar meus dados pessoais
          </option>
        </Select>
      </FormField>

      {status && (
        <div role="status" aria-live="polite">
          <Toast tone={status.tone} message={status.message} />
        </div>
      )}

      <Button type="submit" disabled={isPending} className="min-h-11 w-full">
        {isPending ? "Enviando solicitação..." : "Enviar solicitação"}
      </Button>
    </form>
  );
}
