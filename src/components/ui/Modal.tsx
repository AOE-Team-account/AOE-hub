"use client";

import { useEffect, useRef, type ReactNode } from "react";

interface ModalProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Extra class on the box, for example a wide edit form. */
  boxClass?: string;
  ariaLabelledBy?: string;
  ariaLabel?: string;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({ open, onClose, children, boxClass, ariaLabelledBy, ariaLabel }: ModalProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const overlayDown = useRef(false);
  const overlayUp = useRef(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;

    overlayDown.current = false;
    overlayUp.current = false;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const getFocusable = () =>
      Array.from(boxRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? []).filter(
        (el) => !el.hidden && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden"
      );

    // Move focus into the modal on open.
    const box = boxRef.current;
    const first = getFocusable()[0];
    (first ?? box)?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const focusable = getFocusable();
      const firstEl = focusable[0];
      const lastEl = focusable[focusable.length - 1];
      if (!firstEl || !lastEl) {
        e.preventDefault();
        boxRef.current?.focus();
        return;
      }
      const active = document.activeElement;
      if (e.shiftKey && (active === firstEl || !boxRef.current?.contains(active))) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && (active === lastEl || !boxRef.current?.contains(active))) {
        e.preventDefault();
        firstEl.focus();
      }
    };

    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const prev = previousFocusRef.current;
      if (prev && typeof prev.focus === "function" && document.contains(prev)) {
        prev.focus();
      }
    };
  }, [open]);

  return (
    <div
      className={"modal-overlay" + (open ? " open" : "")}
      onPointerDown={(e) => {
        overlayDown.current = open && e.target === e.currentTarget && e.button === 0;
        overlayUp.current = false;
      }}
      onPointerUp={(e) => {
        overlayUp.current = open && e.target === e.currentTarget;
      }}
      onPointerCancel={() => {
        overlayDown.current = false;
        overlayUp.current = false;
      }}
      onClick={(e) => {
        const dismiss = open && overlayDown.current && overlayUp.current && e.target === e.currentTarget;
        overlayDown.current = false;
        overlayUp.current = false;
        if (dismiss) onClose();
      }}
    >
      <div
        ref={boxRef}
        tabIndex={-1}
        className={boxClass ? "modal-box " + boxClass : "modal-box"}
        role="dialog"
        aria-modal={open ? true : undefined}
        aria-labelledby={ariaLabelledBy}
        aria-label={ariaLabel}
      >
        {children}
      </div>
    </div>
  );
}
