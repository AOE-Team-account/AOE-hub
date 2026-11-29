import type { Metadata } from "next";
import SupportPageClient from "./SupportPageClient";

export const metadata: Metadata = {
  title: "Water a seed · Optional support · AOEhub",
};

export default function SupportPage() {
  return <SupportPageClient />;
}
