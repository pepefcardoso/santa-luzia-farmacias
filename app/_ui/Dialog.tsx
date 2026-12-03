"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "./Button";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}

export function Dialog({ open, onClose, title, children }: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      aria-labelledby="ui-dialog-title"
      className="m-auto w-full max-w-lg rounded-xl border border-brand-200 bg-white p-0 text-ink shadow-xl backdrop:bg-ink/40"
    >
      <div className="flex items-center justify-between border-b border-brand-100 px-5 py-4">
        <h2
          id="ui-dialog-title"
          className="font-display text-lg font-bold text-ink"
        >
          {title}
        </h2>
        <Button
          variant="ghost"
          size="sm"
          onClick={onClose}
          aria-label="Fechar diálogo"
        >
          Fechar
        </Button>
      </div>
      <div className="p-5">{children}</div>
    </dialog>
  );
}
