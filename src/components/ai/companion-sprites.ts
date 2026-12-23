import type { UiKey } from "@/lib/i18n/strings";

export type AssistantSpecies =
  | "classic"
  | "squirrel"
  | "blue-jay"
  | "stellers-jay"
  | "hummingbird"
  | "robin"
  | "snowman"
  | "bee";

export type AtlasName = "motion" | "resting" | "birds" | "wings" | "bee" | "snowman";

export interface SpeciesConfig {
  id: AssistantSpecies;
  labelKey: UiKey;
  idle?: [AtlasName, number];
  move?: [AtlasName, number][];
  eye?: [number, number];
  fly?: boolean;
}

export const SPECIES_LIST: readonly SpeciesConfig[] = [
  { id: "classic", labelKey: "ai.animal.classic" },
  {
    id: "squirrel",
    labelKey: "ai.animal.squirrel",
    idle: ["motion", 1],
    move: [["motion", 2], ["motion", 1], ["motion", 0], ["motion", 1]],
    eye: [0.88, 0.35],
  },
  {
    id: "blue-jay",
    labelKey: "ai.animal.blueJay",
    idle: ["birds", 0],
    move: [["wings", 0], ["birds", 3], ["wings", 1]],
    eye: [0.8, 0.17],
    fly: true,
  },
  {
    id: "stellers-jay",
    labelKey: "ai.animal.stellersJay",
    idle: ["birds", 1],
    move: [["birds", 4], ["wings", 2], ["wings", 3]],
    eye: [0.79, 0.25],
    fly: true,
  },
  {
    id: "hummingbird",
    labelKey: "ai.animal.hummingbird",
    idle: ["birds", 2],
    move: [["birds", 2], ["birds", 5]],
    eye: [0.69, 0.23],
    fly: true,
  },
  {
    id: "robin",
    labelKey: "ai.animal.robin",
    idle: ["resting", 1],
    move: [["motion", 3], ["motion", 4], ["motion", 5]],
    eye: [0.8, 0.21],
    fly: true,
  },
  {
    id: "snowman",
    labelKey: "ai.animal.snowman",
    idle: ["snowman", 0],
    move: [["snowman", 0]],
    eye: [0.53, 0.19],
  },
  {
    id: "bee",
    labelKey: "ai.animal.bee",
    idle: ["bee", 1],
    move: [["bee", 0], ["bee", 1]],
    fly: true,
  },
] as const;

export const SPECIES_MAP: Record<AssistantSpecies, SpeciesConfig> = Object.fromEntries(
  SPECIES_LIST.map((s) => [s.id, s])
) as Record<AssistantSpecies, SpeciesConfig>;

export function isAssistantSpecies(v: string | null): v is AssistantSpecies {
  return !!v && Object.prototype.hasOwnProperty.call(SPECIES_MAP, v);
}

interface AtlasSpec {
  file: string;
  cols: number;
  rows: number;
  divisions?: number[][];
}

const ATLASES: Record<AtlasName, AtlasSpec> = {
  motion: { file: "/assistant/wildlife-motion.webp", cols: 3, rows: 2 },
  resting: { file: "/assistant/wildlife-resting.webp", cols: 2, rows: 1 },
  birds: {
    file: "/assistant/wildlife-jays-hummingbirds.webp",
    cols: 3,
    rows: 2,
    divisions: [
      [0, 0.345, 0.673, 1],
      [0, 1 / 3, 2 / 3, 1],
    ],
  },
  wings: { file: "/assistant/wildlife-jay-flight.webp", cols: 2, rows: 2 },
  bee: { file: "/assistant/wildlife-bumblebee.webp", cols: 2, rows: 1 },
  snowman: { file: "/assistant/assistant-snowman.webp", cols: 1, rows: 1 },
};

export interface SpriteFrame {
  source: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  x: number;
  y: number;
  w: number;
  h: number;
}

const frameCache: Partial<Record<AtlasName, SpriteFrame[]>> = {};
const inflight: Partial<Record<AtlasName, Promise<SpriteFrame[]>>> = {};

export function getCachedFrame(atlas: AtlasName, cell: number): SpriteFrame | undefined {
  return frameCache[atlas]?.[cell];
}

export function requiredAtlasesFor(species: AssistantSpecies): AtlasName[] {
  const cfg = SPECIES_MAP[species];
  const set = new Set<AtlasName>();
  if (cfg.idle) set.add(cfg.idle[0]);
  if (cfg.move) {
    for (const [atlas] of cfg.move) set.add(atlas);
  }
  return [...set];
}

export function loadAtlas(name: AtlasName): Promise<SpriteFrame[]> {
  if (frameCache[name]) return Promise.resolve(frameCache[name]!);
  if (inflight[name]) return inflight[name]!;
  const spec = ATLASES[name];
  const task = (async () => {
    const img = new Image();
    img.decoding = "async";
    img.src = spec.file;
    await img.decode();
    const source = document.createElement("canvas");
    source.width = img.naturalWidth;
    source.height = img.naturalHeight;
    const context = source.getContext("2d", { willReadFrequently: true });
    if (!context) return [];
    context.drawImage(img, 0, 0);
    const frames: SpriteFrame[] = [];
    for (let row = 0; row < spec.rows; row++) {
      for (let col = 0; col < spec.cols; col++) {
        const x = Math.round((spec.divisions?.[row]?.[col] ?? col / spec.cols) * source.width);
        const y = Math.round((row * source.height) / spec.rows);
        const w = Math.round((spec.divisions?.[row]?.[col + 1] ?? (col + 1) / spec.cols) * source.width) - x;
        const h = Math.round(((row + 1) * source.height) / spec.rows) - y;
        const pixels = context.getImageData(x, y, w, h).data;
        let left = w;
        let top = h;
        let right = 0;
        let bottom = 0;
        for (let j = 0; j < h; j++) {
          for (let i = 0; i < w; i++) {
            if (pixels[(j * w + i) * 4 + 3] < 73) continue;
            if (i < left) left = i;
            if (i > right) right = i;
            if (j < top) top = j;
            if (j > bottom) bottom = j;
          }
        }
        if (right < left || bottom < top) {
          left = 0;
          top = 0;
          right = Math.max(0, w - 1);
          bottom = Math.max(0, h - 1);
        }
        left = Math.max(0, left - 3);
        top = Math.max(0, top - 3);
        right = Math.min(w - 1, right + 3);
        bottom = Math.min(h - 1, bottom + 3);
        frames.push({
          source,
          context,
          x: x + left,
          y: y + top,
          w: right - left + 1,
          h: bottom - top + 1,
        });
      }
    }
    frameCache[name] = frames;
    return frames;
  })().catch(() => []);
  inflight[name] = task;
  return task;
}
