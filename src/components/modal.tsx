"use client";

import type { ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";

/** A window over the page. Escape and a click outside close it, unless something in it could get lost. */
export function Modal({
  title,
  onClose,
  footer,
  keep = false,
  wide = false,
  children,
}: {
  title: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  /** Close with its buttons only. */
  keep?: boolean;
  wide?: boolean;
  children: ReactNode;
}) {
  const stay = (event: Event) => {
    if (keep) event.preventDefault();
  };
  return (
    <Dialog.Root open onOpenChange={(open) => (open ? undefined : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/45" />
        <Dialog.Content
          aria-describedby={undefined}
          onEscapeKeyDown={stay}
          onInteractOutside={stay}
          className={`panel fixed left-1/2 top-1/2 z-50 flex max-h-[min(88dvh,48rem)] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden shadow-(--shadow-soft) ${
            wide ? "max-w-3xl" : "max-w-xl"
          }`}
        >
          <header className="flex items-start justify-between gap-3 border-b border-(--border) px-5 py-3.5">
            <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
            <Dialog.Close aria-label="Đóng" className="rounded-md p-1 text-(--text-secondary) hover:bg-(--hover-bg)">
              <X size={20} />
            </Dialog.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer ? (
            <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-(--border) px-5 py-3">{footer}</footer>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
