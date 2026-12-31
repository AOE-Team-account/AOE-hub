import { boardMetadata } from "@/lib/seo/page-metadata-server";
export const dynamic = "force-dynamic";
import { listBuzzoraPosts } from "@/lib/data/experience";
import { getCachedTranslations } from "@/lib/translate/content";
import { BoardTranslations } from "@/components/ui/BoardTranslations";
import { getServerT } from "@/lib/i18n/server";
import { BuzzoraBoardClient } from "./BuzzoraBoardClient";

// The Buzzora Board: news, laws and regulations about homeschooling and
// unschooling, collected daily from government sites and major news outlets.
export function generateMetadata() {
  return boardMetadata("tabs.buzzora");
}

export default async function BuzzoraPage() {
  const posts = await listBuzzoraPosts();
  const { lang } = await getServerT();
  const cached = await getCachedTranslations(lang, posts.flatMap((p) => [
    ...(p.title ? [{ type: "experience-post" as const, id: p.id, field: "title", text: p.title }] : []),
    { type: "experience-post" as const, id: p.id, field: "body", text: p.body },
  ])).catch(() => ({}));
  return <BoardTranslations lang={lang} cached={cached}><BuzzoraBoardClient posts={posts} /></BoardTranslations>;
}
