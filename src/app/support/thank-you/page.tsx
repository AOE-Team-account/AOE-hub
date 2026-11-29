import type { Metadata } from "next";
import ThankYouPageClient from "../ThankYouPageClient";

export const metadata: Metadata = {
  title: "Thank you · AOEhub",
};

export default function ThankYouPage() {
  return <ThankYouPageClient />;
}
