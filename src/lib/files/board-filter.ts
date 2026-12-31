import type { UiKey } from "@/lib/i18n/strings";
import type { FilePost, FileSection } from "@/lib/types";

export type FileBoardFilter = FileSection | "all" | "code-skill";

export const FILE_BOARD_SECTION_OPTION_KEYS: readonly { value: FileBoardFilter; key: UiKey }[] = [
  { value: "all", key: "files.section.all" },
  { value: "curriculum", key: "files.section.curriculum" },
  { value: "games", key: "files.section.games" },
  { value: "books", key: "files.section.books" },
  { value: "cards", key: "files.section.cards" },
  { value: "songs", key: "files.section.songs" },
  { value: "art", key: "files.section.art" },
  { value: "printables", key: "files.section.printables" },
  { value: "apps", key: "files.section.apps" },
  { value: "code-skill", key: "files.media.codeSkill" },
  { value: "other", key: "files.section.other" },
];

export function matchesFileBoardFilter(
  file: Pick<FilePost, "section" | "mediaType" | "title" | "description">,
  filter: FileBoardFilter,
  query = "",
): boolean {
  if (filter === "code-skill") {
    if (file.mediaType !== "code" && file.mediaType !== "skill") return false;
  } else if (filter !== "all" && file.section !== filter) {
    return false;
  }
  if (query && !`${file.title} ${file.description}`.toLowerCase().includes(query.toLowerCase())) {
    return false;
  }
  return true;
}
