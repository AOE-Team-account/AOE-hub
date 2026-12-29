import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

// Games are played on the separate "play." address, inside their file post.
// Opening aoe.name/play directly used to show "page not found", so send
// visitors to the File Board instead, where playable games are shared.
// On the "play." address itself, "/" is rewritten here and stays not found,
// as before: the hub's pages must never appear on the game address.
export default async function PlayIndexPage() {
  const host = ((await headers()).get("host") ?? "").toLowerCase();
  if (host.startsWith("play.")) notFound();
  redirect("/files");
}
