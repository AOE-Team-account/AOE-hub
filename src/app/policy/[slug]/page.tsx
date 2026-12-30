import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getRequestLanguage } from "@/lib/i18n/server";
import { loadPolicy } from "@/lib/policies/load";
import { POLICY_SLUGS } from "@/lib/policies/slugs";
import { policyTabTitle } from "@/lib/policies/title";
import { PolicyView } from "@/components/policy/PolicyView";
import { ContactWarmTop } from "@/components/policy/ContactWarmTop";

export function generateStaticParams() {
  return POLICY_SLUGS.map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  // English keeps its document title; Chinese readers see the policy title in their language.
  const { lang } = await getRequestLanguage();
  const doc = loadPolicy(slug, lang === "zh-CN" || lang === "zh-TW" ? lang : "en");
  return { title: doc ? policyTabTitle(doc.title) : "AOEhub" };
}

export default async function PolicyPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { lang } = await getRequestLanguage();
  const doc = loadPolicy(slug, lang);
  if (!doc) notFound();
  const isContact = slug === "contact";
  return <PolicyView doc={doc} hideTitle={isContact} top={isContact ? <ContactWarmTop /> : undefined} />;
}
