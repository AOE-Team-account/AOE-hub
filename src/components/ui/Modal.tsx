"use client";

import type { ReactNode } from "react";

interface ModalProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Extra class on the box, for example a wide edit form. */
  boxClass?: string;
}

export function Modal({ open, onClose, children, boxClass }: ModalProps) {
  return (
    <div
      className={`modal-overlay${open ? " open" : ""}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={boxClass ? "modal-box " + boxClass : "modal-box"} role={boxClass ? "dialog" : undefined} aria-modal={boxClass ? true : undefined}>{children}</div>
    </div>
  );
}
