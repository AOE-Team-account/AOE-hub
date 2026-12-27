import { boardMetadata } from "@/lib/seo/page-metadata-server";
export const dynamic = "force-dynamic";
import { listBuzzoraPosts } from "@/lib/data/experience";
import { BuzzoraBoardClient } from "./BuzzoraBoardClient";

// The Buzzora Board: news, laws and regulations about homeschooling and
// unschooling, collected daily from government sites and major news outlets.
export function generateMetadata() {
  return boardMetadata("tabs.buzzora");
}

export default async function BuzzoraPage() {
  const posts = await listBuzzoraPosts();
  return <BuzzoraBoardClient posts={posts} />;
}
