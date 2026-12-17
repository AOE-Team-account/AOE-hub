"use client";

import dynamic from "next/dynamic";

// The editor (Tiptap, about 130 kB gzipped) is loaded only when a form that needs it is
// actually shown, so board and post pages (which include the Update form in their menus)
// stay as light as before.
export const HtmlEditor = dynamic(() => import("./HtmlEditor").then((m) => m.HtmlEditor), {
  ssr: false,
  loading: () => <div className="wysi" style={{ minHeight: 200 }} aria-busy="true" />,
});
