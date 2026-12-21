import { createAtmosphere } from "./garden-atmosphere.js?v=woodland-light";
import { createGardenShadows, loadGardenTextures, shadowProjection, sunlight, vertexStride } from "./garden-lighting.js?v=garden-gravel";

const travel = 33;
const pathX = (distance) => 1.65 * Math.sin(distance * .24) - .8 * Math.sin(distance * .47);
const place = (distance, offset = 0, height = 0) => [pathX(distance) + offset, height, 4 - distance];
const entrance = [pathX(4), 1.52, -.085];
const entranceMarker = [entrance[0], 1.62, .12];

export const gardenStops = [
  { camera: 4.6, object: place(9, -1.96), marker: place(9, -1.96, 1.56) },
  { camera: 14.5, object: place(19, 1.98), marker: place(19, 1.98, 1.94) },
  { camera: 26.4, object: place(31, -1.96), marker: place(31, -1.96, 1.76) }
];

export const walkLength = travel;
export const chapterStops = [34, 45, 55, 65, 75, 84].map((camera, index) => ({
  camera,
  side: index % 2 === 0 ? 1 : -1,
  landmark: place(camera + 4.4, index % 2 === 0 ? 2.8 : -2.8, 1.15)
}));
export const journeyLength = 90;

const add = (a, b) => a.map((v, i) => v + b[i]);
const subtract = (a, b) => a.map((v, i) => v - b[i]);
const scale = (a, s) => a.map((v) => v * s);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => scale(a, 1 / (Math.hypot(...a) || 1));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const PI = Math.PI;
const UP = [0, 1, 0];

function color(hex) {
  return [16, 8, 0].map((shift) => ((hex >> shift) & 255) / 255);
}

const clay = {
  grass: color(0x74865d), path: color(0xaaa284),
  stone: [0xa59e88, 0x9a9079, 0xb2a58b, 0x938f81].map(color),
  moss: [0x72965a, 0x809b62, 0x9bb16e, 0x537e54, 0x688b57].map(color),
  dark: color(0x4c6650), stem: color(0x49744d), wood: color(0x8d6545),
  bark: color(0x75543e),
  cream: color(0xffebbc), petal: color(0xe5d9b7), gold: color(0xe1a449),
  rust: color(0x9b6d52), leaf: color(0x78a35f), lilac: color(0xa997a1)
};

const materials = new Map([
  [clay.wood, 1], [clay.bark, 1],
  [clay.path, -2], ...clay.stone.map((tint) => [tint, 2]),
  [clay.grass, 3], ...clay.moss.map((tint) => [tint, 4])
]);
const leafTint = color(0xebe9bd);

function buildGarden() {
  let vertices = new Float32Array(2097152);
  let cursor = 0;
  let seed = 3392;
  function random() {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const pick = (items) => items[Math.floor(random() * items.length)];
  function vertex(position, normal, tint, sway = 0, material = materials.get(tint) ?? 0, uv = [0, 0]) {
    if (cursor + vertexStride > vertices.length) {
      const expanded = new Float32Array(Math.ceil(vertices.length * 1.6));
      expanded.set(vertices);
      vertices = expanded;
    }
    vertices.set(position, cursor);
    vertices.set(normal, cursor + 3);
    vertices.set(tint, cursor + 6);
    vertices[cursor + 9] = sway;
    vertices[cursor + 10] = material;
    vertices.set(uv, cursor + 11);
    cursor += vertexStride;
  }
  function face(a, b, c, d, normal, tint) {
    for (const point of [a, b, c, a, c, d]) vertex(point, normal, tint);
  }
  function ellipsoid(center, radii, tint, sides = 9, rings = 6, sway = 0, shape = 0, material) {
    function sample(j, i) {
      const angle = i * 2 * PI / sides;
      const phi = j * PI / rings;
      const direction = [Math.sin(phi) * Math.cos(angle), Math.cos(phi), Math.sin(phi) * Math.sin(angle)];
      const contour = 1 + shape * (.52 * Math.sin(angle * 3 + phi * 2.4 + center[2]) + .48 * Math.cos(phi * 3.5 - angle * 4));
      return {
        p: add(center, direction.map((v, axis) => v * radii[axis] * contour)),
        n: unit(direction.map((v, axis) => v / radii[axis]))
      };
    }
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < sides; i++) {
        const a = sample(j, i), b = sample(j + 1, i);
        const c = sample(j + 1, i + 1), d = sample(j, i + 1);
        for (const point of [a, b, c, a, c, d]) vertex(point.p, point.n, tint, sway, material);
      }
    }
  }
  function spray(center, width, height, angle, tile, lean, tint = leafTint) {
    const right = [Math.cos(angle), 0, Math.sin(angle)];
    const up = [-right[2] * lean, 1, right[0] * lean];
    const normal = unit(cross(right, up));
    const base = [tile % 2 * .5, Math.floor(tile / 2) * .5];
    const coords = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (const i of [0, 1, 2, 0, 2, 3]) {
      const [x, y] = coords[i];
      const point = add(center, add(scale(right, width * .5 * x), scale(up, height * .5 * y)));
      const uv = [base[0] + .25 + x * .246, base[1] + .25 - y * .246];
      vertex(point, normal, tint, .52 + y * .23, 5, uv);
    }
  }
  // Curved cutout surfaces add photographed detail while staying in world space.
  function relief(center, width, height, yaw, tile, kind, bend, motion = 0, lean = 0) {
    const right = [Math.cos(yaw), 0, Math.sin(yaw)];
    const outward = [-right[2], 0, right[0]];
    const columns = 6, rows = 4;
    const uvOffset = [tile % 2 * .5, Math.floor(tile / 2) * .5];

    function sample(i, j) {
      const u = i / columns, v = j / rows;
      const arch = Math.sin(u * PI);
      const projection = bend * arch * (.64 + .36 * Math.sin(v * PI));
      const x = (u - .5) * width;
      const normal = unit(add(outward, scale(right, -bend * PI * Math.cos(u * PI) / width)));
      return {
        point: add(center, add(scale(right, x), [outward[0] * (projection + lean * v), v * height, outward[2] * (projection + lean * v)])),
        normal,
        uv: [uvOffset[0] + .003 + u * .494, uvOffset[1] + .003 + (1 - v) * .494],
        sway: motion * v * v
      };
    }
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        const a = sample(i, j), b = sample(i + 1, j);
        const c = sample(i + 1, j + 1), d = sample(i, j + 1);
        for (const v of [a, b, c, a, c, d]) vertex(v.point, v.normal, leafTint, v.sway, kind, v.uv);
      }
    }
  }
  function understory(x, z, size, tile) {
    for (const offset of [0, PI / 2, PI * .78]) {
      const angle = offset + x * .39 + z * .26;
      spray([x, size * .38, z], size * 1.62, size, angle, tile, .23 + random() * .38);
    }
  }
  function tube(from, to, bottom, top, tint, sides = 9) {
    const axis = unit(subtract(to, from));
    const across = unit(cross(axis, Math.abs(axis[1]) > .95 ? [1, 0, 0] : UP));
    const other = cross(axis, across);
    for (let i = 0; i < sides; i++) {
      const ring = (index) => add(scale(across, Math.cos(index * 2 * PI / sides)), scale(other, Math.sin(index * 2 * PI / sides)));
      const n = ring(i), m = ring(i + 1);
      const a = add(from, scale(n, bottom)), b = add(from, scale(m, bottom));
      const c = add(to, scale(m, top)), d = add(to, scale(n, top));
      for (const [p, radial] of [[a, n], [b, m], [c, m], [a, n], [c, m], [d, n]]) vertex(p, radial, tint);
      for (const p of [to, c, d]) vertex(p, axis, tint);
      for (const p of [from, a, b]) vertex(p, scale(axis, -1), tint);
    }
  }
  function flower(x, y, z, height, tint) {
    const lean = (random() - .5) * .19;
    tube([x, y, z], [x + lean, y + height, z], .018, .011, clay.stem, 5);
    ellipsoid([x - .055, y + height * .49, z], [.101, .039, .055], clay.leaf, 6, 4);
    for (let i = 0; i < 5; i++) {
      const angle = (i * 2 * PI) / 5;
      ellipsoid([x + lean + Math.cos(angle) * .083, y + height + .037, z + Math.sin(angle) * .075], [.071, .028, .058], tint, 6, 4);
    }
    ellipsoid([x + lean, y + height + .058, z], [.049, .032, .047], clay.gold, 7, 4);
  }
  function grass(x, z, height, tint) {
    for (let i = 0; i < 5; i++) {
      const angle = random() * PI * 2;
      const side = [Math.cos(angle), 0, Math.sin(angle)];
      const foot = [x + (random() - .5) * .16, .012, z + (random() - .5) * .16];
      const base = scale(side, .034);
      const tip = add(foot, [side[0] * height * .66, height * (.53 + random() * .46), side[2] * height * .66]);
      vertex(subtract(foot, base), UP, tint);
      vertex(add(foot, base), UP, tint);
      vertex(tip, UP, mix(tint, clay.cream, .27), .4);
    }
  }
  function fern(x, z, height) {
    for (let blade = 0; blade < 4; blade++) {
      const angle = blade * PI / 2 + random() * .64;
      const outward = [Math.cos(angle), 0, Math.sin(angle)];
      const across = [-outward[2], 0, outward[0]];
      const stem = (t) => [x + outward[0] * t * height * .68, .03 + Math.sin(t * 2.04) * height, z + outward[2] * t * height * .68];
      for (let index = 0; index < 6; index++) {
        const t = .2 + .13 * index;
        const point = stem(t);
        tube(stem(Math.max(0, t - .16)), point, .012, .009, clay.stem, 5);
        const span = height * (.31 - t * .21);
        for (const side of [-1, 1]) {
          const center = add(add(point, scale(across, span * side)), scale(outward, .035));
          const tip = add(center, add(scale(across, span * .76 * side), scale(outward, .065)));
          const green = mix(clay.stem, clay.leaf, .32 + t * .56);
          vertex(point, UP, green, .26);
          vertex(add(center, [0, .025, .021]), UP, green, .64);
          vertex(tip, UP, mix(green, clay.cream, .16), .73);
          vertex(point, UP, green, .26);
          vertex(tip, UP, mix(green, clay.cream, .16), .73);
          vertex(add(center, [0, .02, -.04]), UP, clay.stem, .64);
        }
      }
    }
  }
  function mushroom(x, z, size, tint) {
    tube([x, 0, z], [x + size * .1, size * .55, z], size * .13, size * .09, clay.cream, 7);
    ellipsoid([x + size * .1, size * .55, z], [size * .38, size * .19, size * .34], tint, 12, 6);
    for (let i = 0; i < 3; i++) {
      const angle = i * 2.4;
      ellipsoid([x + size * (.1 + Math.cos(angle) * .2), size * .701, z + Math.sin(angle) * size * .18], [size * .057, size * .017, size * .052], clay.cream, 6, 4);
    }
  }
  function tree(distance, offset, size) {
    const [x, , z] = place(distance, offset);
    const ground = bank(distance, offset);
    const lean = (random() - .5) * size * .23;
    ellipsoid([x + .18, .004, z - .1], [size * .66, .014, size * .41], mix(clay.grass, clay.dark, .25), 10, 5);
    const branch = [x + lean * .44, size * .47, z + size * .025];
    const trunkBend = [x - lean * .22, ground + size * .19, z - size * .031];
    tube([x, ground - .085, z], trunkBend, size * .121, size * .089, clay.bark, 15);
    tube(trunkBend, branch, size * .09, size * .053, clay.bark, 15);
    tube(branch, [x + lean, size * 1.14, z], size * .055, size * .023, clay.bark, 13);
    for (let root = 0; root < 5; root++) {
      const angle = root * PI / 2.5 + z * .07;
      const middle = [x + Math.cos(angle) * size * .13, ground + size * .054, z + Math.sin(angle) * size * .15];
      const tip = [x + Math.cos(angle) * size * .28, ground - .015, z + Math.sin(angle) * size * .28];
      tube([x, ground + size * .18, z], middle, size * .045, size * .030, clay.bark, 8);
      tube(middle, tip, size * .030, .011, clay.bark, 8);
    }
    if (Math.abs(offset) < 7.2) {
      const towardTrail = (offset < 0 ? 1 : -1) * .37;
      relief([x, ground - size * .21, z + size * .25], size * 1.08, size * 1.34,
        towardTrail, 0, 7, size * .065);
    }
    const tint = pick(clay.moss);
    ellipsoid([x + lean, size * 1.28, z], [size * .33, size * .38, size * .27], tint, 12, 8, .56, .16);
    for (let index = 0; index < 5; index++) {
      const angle = index * 2.4 + (z % 4);
      const dx = Math.cos(angle), dz = Math.sin(angle);
      const bough = [x + lean + dx * size * (.29 + random() * .17), size * (.92 + random() * .28), z + dz * size * .34];
      const first = add(branch, [dx * size * .18, size * .29, dz * size * .12]);
      tube(branch, first, size * .038, size * .025, clay.bark, 9);
      tube(first, bough, size * .025, size * .007, clay.wood, 8);
      ellipsoid(add(bough, [0, size * .16, 0]), [size * .216, size * .25, size * .188], pick(clay.moss), 10, 6, .68, .22);
      for (let sprayIndex = 0; sprayIndex < 5; sprayIndex++) {
        const turn = angle + sprayIndex * 1.77;
        const spread = size * (.34 + random() * .23);
        const center = add(bough, [Math.cos(turn) * size * .18, size * (.035 + random() * .40), Math.sin(turn) * size * .19]);
        spray(center, spread * 1.56, spread * 1.37, turn, 0, (random() - .5) * 1.44);
      }
    }
  }
  function arch(distance, size) {
    const [x, , z] = place(distance);
    const arc = (angle, rib = 0) => {
      const sway = .045 * Math.sin(angle * 8.2 + rib) + rib * .075;
      return [x + Math.cos(angle) * (1.31 + sway) * size,
        (.075 + (Math.sin(angle) + .64) * 2.02) * size,
        z + Math.sin(angle * 3.5 + rib) * .075 + rib * .108];
    };
    const start = -.675, end = PI + .675, segments = 34;
    for (const rib of [-1, 0, 1]) {
      for (let i = 0; i < segments; i++) {
        const a = start + (end - start) * i / segments;
        const b = start + (end - start) * (i + 1) / segments;
        const radius = (rib === 0 ? .176 : .088) * size;
        tube(arc(a, rib), arc(b, rib), radius * (1 + .14 * Math.sin(a * 15.0)),
          radius * (1 + .14 * Math.sin(b * 15.0)), rib === 0 ? clay.bark : clay.wood, 11);
      }
    }
    for (let i = 0; i < 25; i++) {
      const angle = start + (end - start) * i / 24;
      const anchor = arc(angle);
      const front = add(anchor, [Math.sin(i * 2.5) * .10, -.08, .18]);
      const twine = arc(angle + .065, Math.sin(i) * 1.75);
      tube(front, twine, .034 * size, .022 * size, clay.bark, 7);
      if (i % 4 === 0) ellipsoid(front, [.16 * size, .12 * size, .066], pick(clay.moss), 9, 6, 0, .31);
      const twineYaw = (i % 3 - 1) * .32;
      relief([front[0], front[1] - size * .22, front[2]], size * (.61 + random() * .29),
        size * (.63 + random() * .38), twineYaw, 0, 6, .105, .12, .04);
      if (i % 3 === 1) spray(add(front, [0, -.19, .029]), size * .36, size * .54, i * .39, 3, .24);
    }
  }

  function bank(distance, offset) {
    const rise = Math.max(0, Math.abs(offset) - 1.39);
    return -.016 + (1 - Math.exp(-rise * .43))
      * (.55 + .23 * Math.sin(distance * .62 + offset) + .24 * Math.sin(distance * .21 - offset * .81));
  }

  function bankVertex(distance, offset) {
    const position = place(distance, offset, bank(distance, offset));
    const along = subtract(place(distance + .1, offset, bank(distance + .1, offset)), position);
    const across = subtract(place(distance, offset + .1, bank(distance, offset + .1)), position);
    return { position, normal: unit(cross(across, along)) };
  }

  face([-65, -.025, 28], [65, -.025, 28], [65, -.025, -137], [-65, -.025, -137], UP, clay.grass);
  const offsets = [1.35, 1.65, 2.10, 2.85, 4, 6.4, 9, 14, 24];
  for (let d = -10; d < 112; d += .74) {
    for (const side of [-1, 1]) {
      for (let i = 0; i < offsets.length - 1; i++) {
        const near = side * offsets[i], far = side * offsets[i + 1];
        const a = bankVertex(d, near), b = bankVertex(d, far);
        const c = bankVertex(d + .74, far), e = bankVertex(d + .74, near);
        const tint = i < 2 ? clay.moss[3] : clay.grass;
        for (const point of [a, b, c, a, c, e]) vertex(point.position, point.normal, tint);
      }
    }
  }
  function pathWidth(distance) {
    return 1.30 + .12 * Math.sin(distance * 1.62) + .065 * Math.sin(distance * 4.6);
  }
  function pathHeight(distance, offset) {
    const lane = offset / pathWidth(distance);
    return .009 - .020 * Math.pow(Math.abs(lane), 1.6)
      + .010 * Math.sin(distance * 3.3 + offset * 4.5)
      + .008 * Math.sin(distance * 7.1 - offset * 8.0);
  }
  function pathVertex(distance, lane) {
    const offset = lane * pathWidth(distance);
    const height = pathHeight(distance, offset);
    const across = pathHeight(distance, offset + .04) - height;
    const along = pathHeight(distance + .04, offset) - height;
    return { position: place(distance, offset, height), normal: unit([-across, .04, along]), lane };
  }
  const lanes = [-1, -.77, -.47, -.15, .15, .47, .77, 1];
  for (let d = -9; d < 112; d += .24) {
    for (let i = 0; i < lanes.length - 1; i++) {
      const a = pathVertex(d, lanes[i]), b = pathVertex(d, lanes[i + 1]);
      const c = pathVertex(d + .24, lanes[i + 1]), e = pathVertex(d + .24, lanes[i]);
      for (const point of [a, b, c, a, c, e]) {
        vertex(point.position, point.normal, clay.path, 0, -2, [point.lane, 0]);
      }
    }
  }

  // Raised chips supplement the small grains in the surface texture.
  const gardenSeed = seed;
  seed = 928127;
  const gravel = [0x9b917d, 0x777366, 0x8e877a, 0x635d50, 0xa29985, 0x827862].map(color);
  for (let d = -6; d < 106; d += .26) {
    for (let i = 0; i < 4; i++) {
      const distance = d + random() * .25;
      const lane = (i === 0 ? .66 + random() * .32 : random()) * (random() < .5 ? -1 : 1);
      const offset = pathWidth(distance) * lane;
      const [x, , z] = place(distance, offset);
      const chip = .015 + random() * random() * .069;
      const height = chip * (.27 + random() * .25);
      ellipsoid([x, pathHeight(distance, offset) + .001, z], [chip, height, chip * (.62 + random() * .65)],
        pick(gravel), 6, 2, 0, .38, 2);
    }
  }
  seed = gardenSeed;
  for (let d = -.65; d < 105; d += 1.34) {
    const [x, , z] = place(d, Math.sin(d * 1.4) * .37);
    ellipsoid([x, -.023 + random() * .026, z], [.065 + random() * .11, .022 + random() * .025, .050 + random() * .084],
      pick(clay.stone), 15, 7, 0, .34);
    for (const side of [-1, 1]) {
      const offset = side * (.82 + random() * .56);
      const [sx, , sz] = place(d + random() * .6, offset);
      if (random() < .70) ellipsoid([sx, .015, sz], [.06 + random() * .22, .021 + random() * .055, .075 + random() * .14],
        pick(clay.stone), 10, 5, 0, .36);
      if (Math.abs(offset) > 1.10) ellipsoid([sx + side * .17, .022, sz + .17], [.16 + random() * .19, .06, .24],
        pick(clay.moss), 9, 5, 0, .3, 3);
    }
  }
  const litter = [0x7d663e, 0x655737, 0x9c7448, 0x887752, 0x53603d].map(color);
  for (let d = -3.0; d < 106; d += .135) {
    const side = random() < .5 ? -1 : 1;
    const offset = side * (1.02 + random() * .62);
    const [x, , z] = place(d, offset);
    const y = Math.max(pathHeight(d, offset) + .010, bank(d, offset) + .004);
    const width = .021 + random() * .035, length = .070 + random() * .065;
    const turn = random() * 2 * PI;
    const axis = [Math.sin(turn) * length, 0, Math.cos(turn) * length];
    const wing = [Math.cos(turn) * width, 0, -Math.sin(turn) * width];
    const base = [x, y, z];
    const tip = add(base, axis);
    const ridge = add(mix(base, tip, .44), [0, .012, 0]);
    const left = add(mix(base, tip, .32), wing);
    const right = subtract(mix(base, tip, .50), wing);
    const tint = pick(litter);
    for (const point of [base, left, ridge, left, tip, ridge]) vertex(point, UP, tint);
    for (const point of [base, ridge, right, right, ridge, tip]) vertex(point, UP, scale(tint, .82));
  }
  for (let d = -4; d < 111; d += 2.35) {
    for (const side of [-1, 1]) {
      const distance = d + random() * 1.4;
      const clearing = chapterStops.some((stop) => stop.side === side && Math.abs(distance - stop.camera - 4.4) < 3.5);
      tree(distance, side * ((clearing ? 6.6 : 3.25) + random() * 2.5), 1.28 + random() * 2.15);
      if (d % 4 < 2) tree(distance + 1, side * (6.4 + random() * 3.5), 2.2 + random() * 2.1);
      const [x, , z] = place(distance, side * ((clearing ? 5.7 : 2.55) + random() * .8));
      ellipsoid([x, .16, z], [.58 + random() * .3, .36 + random() * .28, .65], pick(clay.moss), 11, 7, .18, .31);
      if (random() < .87) understory(x - side * .37, z + .18, .59 + random() * .42, 1);
      const [hx, , hz] = place(distance, side * (6.7 + random() * 3));
      ellipsoid([hx, -.22, hz], [2.2 + random() * 2, .8 + random() * .8, 2.4], pick(clay.moss), 10, 5);
    }
  }
  for (let d = -.6; d < 104; d += .69) {
    const side = random() < .5 ? -1 : 1;
    const [x, , z] = place(d, side * (1.48 + random() * .98));
    const tint = pick([clay.petal, clay.petal, clay.lilac, clay.cream]);
    if (random() < .105) mushroom(x, z, .32 + random() * .23, clay.rust);
    else if (random() < .21) flower(x, 0, z, .13 + random() * .12, tint);
    if (random() < .45) ellipsoid([x + .13, .025, z + .15], [.21, .12, .19], pick(clay.stone), 8, 5);
    understory(x + side * .19, z, .44 + random() * .62, random() > .64 ? 3 : 2);
  }
  for (let d = -2; d < 103; d += .25) {
    const side = random() < .5 ? -1 : 1;
    const [x, , z] = place(d, side * (1.31 + random() * 2));
    grass(x, z, .12 + random() * .22, pick(clay.moss));
  }
  for (let d = 2.3; d < 92; d += 1.65) {
    const side = random() < .5 ? -1 : 1;
    const [x, , z] = place(d, side * (1.69 + random() * 1.92));
    fern(x, z, .28 + random() * .47);
  }
  // Fallen wood and broken rock follow the shape of the banks.
  for (let d = -2.2; d < 96; d += 3.1) {
    const side = random() < .5 ? -1 : 1;
    const offset = side * (1.81 + random() * 1.45);
    const y = bank(d, offset);
    const [x, , z] = place(d, offset);
    if (random() < .38) {
      const tip = [x + side * (.52 + random() * .40), y + .1, z - .81];
      tube([x, y + .13, z], tip, .17, .093, clay.bark, 12);
      tube([x, y + .12, z + .012], [x, y + .13, z + .024], .125, .123, clay.wood, 12);
      for (let i = 0; i < 5; i++) {
        const seam = mix([x, y + .27, z], tip, i * .15);
        ellipsoid(seam, [.16, .077, .21], pick(clay.moss), 9, 5, 0, .38);
      }
    } else {
      const height = .14 + random() * .27;
      ellipsoid([x, y + height * .29, z], [.28 + random() * .35, height, .25 + random() * .31],
        pick(clay.stone), 13, 8, 0, .43);
      ellipsoid([x - .08, y + height * 1.05, z + .05], [.24, height * .34, .19], pick(clay.moss), 10, 6, 0, .38);
    }
  }
  // A few small luminous fungi cluster at the roots near the trail.
  for (const [d, offset] of [[3.6, -1.85], [16.8, 1.77], [29.2, -1.85], [41.6, 2.1], [67.3, -2.03], [81.1, 1.9]]) {
    for (let i = 0; i < 4; i++) {
      const at = d + i * .15, across = offset + Math.sin(i * 2.4) * .19;
      const y = bank(at, across), height = .105 + random() * .15;
      const [x, , z] = place(at, across);
      tube([x, y, z], [x - .028, y + height, z], .015, .011, clay.cream, 7);
      ellipsoid([x - .028, y + height, z], [.081, .043, .066], clay.gold, 12, 6, 0, .22, -1);
    }
  }
  for (let d = -4.5; d < 96; d += 1.18) {
    for (const side of [-1, 1]) {
      const offset = side * (2.55 + random() * 2.3), at = d + random() * .8;
      const [x, y, z] = place(at, offset, bank(at, offset));
      const width = .45 + random() * .53;
      for (const turn of [0, 1.8]) {
        spray([x, y + width * .15, z], width, width * .45, turn + d, 2, 1.1);
      }
    }
  }
  for (let d = -3.2; d < 99; d += .81) {
    for (const side of [-1, 1]) {
      const at = d + random() * .57;
      const offset = side * (1.56 + random() * 1.08);
      const width = .82 + random() * .92;
      const floor = bank(at, offset);
      const [x, , z] = place(at, offset);
      const tilt = side * (.31 + random() * .69);
      const tile = random() < .72 ? 1 : random() < .46 ? 2 : 3;
      const height = width * (tile === 2 ? .93 : .63);
      relief([x, floor - .07, z], width, height, tilt, tile, 6, width * .16, .19, .10);
      if (random() < .70) {
        relief([x + side * .21, floor - .055, z - .16], width * .81, height * .81,
          tilt - side * .97, tile, 6, width * .12, .12, .09);
      }
      if (random() < .56) {
        const back = offset + side * (.57 + random() * 1.2);
        const [bx, y, bz] = place(at + .28, back, bank(at + .28, back));
        const boulder = random() < .50;
        relief([bx, y - .11, bz], width * 1.29, width * (boulder ? .84 : .53),
          tilt * .47, boulder ? 1 : 2, 7, .21);
      }
      if (random() < .38) {
        const back = offset + side * (2.4 + random() * 1.62);
        const [bx, y, bz] = place(at + .34, back, bank(at + .34, back));
        relief([bx, y - .11, bz], width * 1.72, width * 1.22,
          tilt * .87, 0, 6, .37, .20, .21);
      }
    }
  }

  arch(4, 1);
  relief([entrance[0] + 1.19, 1.03, entrance[2] + .28], .66, .89, .17, 3, 7, .09, .018);
  arch(35.4, 1.05);
  arch(90.4, 1.14);

  const landmarks = [
    ...gardenStops.map(({ object }, tile) => ({ point: object, atlas: 8, tile, size: [2.05, 2.08, 2.04][tile] })),
    ...chapterStops.map(({ landmark }, index) => ({
      point: landmark, atlas: index === 3 || index === 5 ? 8 : 9,
      tile: [0, 1, 2, 1, 3, 3][index], size: [3.4, 3.36, 2.75, 2.6, 3.03, 2.7][index]
    }))
  ];
  for (const [index, landmark] of landmarks.entries()) {
    const { point, atlas, tile, size } = landmark;
    const [x, , z] = point;
    const distance = 4 - z;
    const side = x < pathX(distance) ? -1 : 1;
    const yaw = side * .33;
    const width = size * (atlas === 8 ? .92 : 1.04);
    const y = -.12;
    const foundation = [x, -.02, z - .08];
    ellipsoid(foundation, [size * .29, .13, size * .18], clay.moss[3], 11, 6, 0, .38);
    relief([x, y, z - .20], width, size, yaw, tile, atlas, size * .14);
    // A foreground fern and loose moss-grown stones join each footing to the surrounding bank.
    relief([x + side * size * .36, -.06, z + .36], size * .52, size * .33,
      yaw - .55, index % 3 === 2 ? 2 : 1, 6, .15, .19);
    relief([x - side * size * .32, -.12, z + .30], size * .38, size * .23, yaw,
      2, 7, .14);
  }

  return vertices.subarray(0, cursor);
}

const vertexSource = `
  attribute vec3 position;
  attribute vec3 normal;
  attribute vec3 tint;
  attribute float sway;
  attribute float material;
  attribute vec2 texCoord;
  uniform mat4 view;
  uniform mat4 projection;
  uniform mediump float time;
  uniform float travelWind;
  varying vec3 surface;
  varying vec3 world;
  varying vec3 base;
  varying float depth;
  varying mediump float surfaceKind;
  varying mediump vec2 atlasUV;
  varying mediump vec3 shadowPoint;
  ${shadowProjection}
  void main() {
    float pulse = sin(position.z * .41 + position.x * .6 + time * 1.25 + travelWind * .4);
    vec3 animated = position + vec3(pulse * .078, pulse * .025, pulse * .037) * sway;
    vec4 eye = view * vec4(animated, 1.0);
    depth = -eye.z;
    surface = normal;
    world = animated;
    base = tint;
    surfaceKind = material;
    atlasUV = texCoord;
    shadowPoint = toShadow(position) * .5 + .5;
    gl_Position = projection * eye;
  }
`;

const fragmentSource = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
  precision highp float;
  #else
  precision mediump float;
  #endif
  varying vec3 surface;
  varying vec3 world;
  varying vec3 base;
  varying float depth;
  varying mediump float surfaceKind;
  varying mediump vec2 atlasUV;
  varying mediump vec3 shadowPoint;
  uniform vec3 gateCenter;
  uniform vec3 focusCenter;
  uniform vec3 eyePosition;
  uniform vec3 lanternCenter;
  uniform vec3 sunDirection;
  uniform float gateIntensity;
  uniform float focusIntensity;
  uniform mediump float time;
  uniform sampler2D materialsTexture;
  uniform sampler2D foliageTexture;
  uniform sampler2D plantsTexture;
  uniform sampler2D naturalTexture;
  uniform sampler2D stopsTexture;
  uniform sampler2D featuresTexture;
  uniform sampler2D pathTexture;
  uniform sampler2D shadowMap;
  uniform float shadowTexel;

  vec3 sampleMaterial(vec2 coordinate, vec2 quadrant) {
    vec2 repeatUV = 1.0 - abs(fract(coordinate * .5) * 2.0 - 1.0);
    return texture2D(materialsTexture, quadrant + .009 + repeatUV * .482).rgb;
  }

  vec3 sampleGravel(vec2 coordinate) {
    vec2 tile = 1.0 - abs(fract(coordinate * .5) * 2.0 - 1.0);
    return texture2D(pathTexture, .003 + tile * .994).rgb;
  }

  float shadowTap(vec2 offset, float compare) {
    vec2 stored = texture2D(shadowMap, shadowPoint.xy + offset * shadowTexel).rg;
    return step(compare, stored.r + stored.g / 255.0);
  }

  float sunlightAt(float facing) {
    vec2 edge = min(shadowPoint.xy, 1.0 - shadowPoint.xy);
    float weight = smoothstep(.018, .112, min(edge.x, edge.y));
    if (shadowTexel <= 0.0 || weight <= .001 || shadowPoint.z <= .03 || shadowPoint.z >= .98) return 1.0;
    float compare = shadowPoint.z - (.00085 + (1.0 - facing) * .00130);
    float taps = shadowTap(vec2(0.0), compare) * 2.0;
    taps += shadowTap(vec2(1.55, .43), compare) + shadowTap(vec2(-1.48, -.30), compare);
    taps += shadowTap(vec2(-.44, 1.65), compare) + shadowTap(vec2(.33, -1.61), compare);
    return mix(1.0, taps / 6.0, weight);
  }

  void main() {
    vec3 n = normalize(surface);
    vec3 sunVector = normalize(sunDirection);
    float treeFilter = sin(world.x * 1.20 + world.z * .77 + .10 * time) * cos(world.z * 1.54 - .13 * time);
    float soilLight = smoothstep(.13, .79, treeFilter);
    vec3 albedo = base;
    float leaf = step(4.5, surfaceKind) * (1.0 - step(6.5, surfaceKind));
    float photo = step(5.5, surfaceKind);
    if (surfaceKind < -1.5) {
      vec2 ground = vec2(world.x * .92 + world.z * .34, world.z * .94 - world.x * .34) * .83;
      vec3 aggregate = sampleGravel(ground);
      float footprint = sin(world.z * 1.7 + sin(world.x * 4.2)) * cos(world.x * 5.0 - world.z * 2.4);
      float roughEdge = sin(world.z * 22.0 + world.x * 12.1) * .055 + footprint * .10;
      float verge = smoothstep(.68, 1.0, abs(atlasUV.x) + roughEdge);
      vec3 groundCover = sampleMaterial(world.xz * 1.16, vec2(0.0, .5));
      albedo = mix(aggregate * (1.05 + .16 * footprint), groundCover * vec3(.68, .79, .58), verge * .88);
      if (depth < 10.0) {
        vec3 luminance = vec3(.25, .62, .13);
        float grain = dot(aggregate, luminance);
        float dx = dot(sampleGravel(ground + vec2(.006, 0.0)), luminance) - grain;
        float dz = dot(sampleGravel(ground + vec2(0.0, .006)), luminance) - grain;
        vec2 bump = vec2(.92 * dx - .34 * dz, .34 * dx + .94 * dz);
        n = normalize(n + vec3(-bump.x, 0.0, -bump.y) * 2.7 * (1.0 - smoothstep(4.0, 10.0, depth)));
      }
    } else if (surfaceKind > 4.5) {
      vec4 pixel;
      if (surfaceKind > 8.5) pixel = texture2D(featuresTexture, atlasUV);
      else if (surfaceKind > 7.5) pixel = texture2D(stopsTexture, atlasUV);
      else if (surfaceKind > 6.5) pixel = texture2D(naturalTexture, atlasUV);
      else if (surfaceKind > 5.5) pixel = texture2D(plantsTexture, atlasUV);
      else pixel = texture2D(foliageTexture, atlasUV);
      if (pixel.a < .43) discard;
      albedo = pixel.rgb * mix(vec3(.83, .90, .77), vec3(.93, .96, .87), photo);
      if (!gl_FrontFacing) n = -n;
    } else if (surfaceKind > .5) {
      vec2 quadrant = vec2(0.0);
      float frequency = .84;
      if (surfaceKind > 3.5) { quadrant = vec2(.5, .5); frequency = 1.10; }
      else if (surfaceKind > 2.5) { quadrant = vec2(0.0, .5); frequency = 1.04; }
      else if (surfaceKind > 1.5) { quadrant = vec2(.5, 0.0); frequency = 1.34; }
      vec3 axis = pow(abs(n), vec3(5.0));
      axis /= max(.001, axis.x + axis.y + axis.z);
      vec3 textureColor = sampleMaterial(world.zy * frequency, quadrant) * axis.x
        + sampleMaterial(world.xz * frequency, quadrant) * axis.y
        + sampleMaterial(world.xy * frequency, quadrant) * axis.z;
      float luminance = dot(textureColor, vec3(.25, .64, .11));
      albedo = mix(base * (.52 + luminance * 1.03), textureColor, surfaceKind > 2.5 ? .47 : .40);
    }
    float facing = max(dot(n, sunVector), 0.0);
    float transmitted = leaf * max(0.0, -dot(n, sunVector)) * .17;
    float shadow = sunlightAt(facing);
    float pathBounce = surfaceKind < -1.5 ? .12 : 0.0;
    float overhead = .33 + max(n.y, 0.0) * .16 + max(0.0, -n.y) * .085 + photo * .43 + pathBounce;
    float contact = mix(.84, 1.0, smoothstep(0.0, .56, world.y));
    vec3 diffuse = albedo * contact * (overhead + ((.65 - photo * .28) * facing + transmitted) * shadow);
    vec3 lit = diffuse + vec3(.095, .056, .018) * facing * shadow * (1.0 - photo * .46);
    float sunPatch = smoothstep(.32, .84, sin(world.z * .29 + world.x * 1.23)
      * sin(world.z * .62 - world.x * .49));
    lit += albedo * vec3(.27, .16, .045) * (soilLight * .6 + sunPatch * .7)
      * (1.0 - smoothstep(.19, 1.65, world.y));
    float grit = sin(world.x * 79.0 + world.z * 61.0) * cos(world.z * 69.0 + world.y * 53.0);
    lit *= 1.0 + grit * .027 * (1.0 - smoothstep(5.0, 13.0, depth));
    float gateLight = exp(-length(world - gateCenter) * 1.6) * gateIntensity;
    float focusLight = exp(-length(world - focusCenter) * 2.35) * focusIntensity;
    lit += vec3(.36, .22, .074) * (gateLight + focusLight);
    vec3 eye = normalize(eyePosition - world);
    float damp = smoothstep(.10, .70, sin(world.x * 6.8 + world.z * 4.52)
      * sin(world.z * 5.11 - world.x * 2.62));
    if (surfaceKind < -1.5 || (surfaceKind > 1.5 && surfaceKind < 2.5)) {
      float sheen = pow(max(dot(n, normalize(eye + sunVector)), 0.0), 22.0);
      float reflection = pow(1.0 - max(dot(n, eye), 0.0), 4.0);
      lit = mix(lit, lit * .76, damp * .70);
      float grainSheen = surfaceKind < -1.5 ? .44 : 1.0;
      lit += vec3(.93, .88, .66) * (sheen * .42 * shadow + reflection * .12) * damp * grainSheen;
    }
    float lantern = exp(-length((world - lanternCenter) * vec3(.88, 1.1, .88)) * 2.8);
    float archLamp = exp(-length(world - (gateCenter + vec3(1.17, -.025, .37))) * 3.8);
    lit += vec3(.65, .26, .052) * (lantern + archLamp * .89) * (.86 + .14 * sin(time * 5.3));
    if (surfaceKind < -.5 && surfaceKind > -1.5) lit += vec3(.32, .31, .105) * (.85 + sin(world.y * 14.0 + time * .8) * .15);
    float canopyGap = smoothstep(.08, .26, treeFilter) * (1.0 - smoothstep(.66, 1.0, treeFilter));
    vec3 mist = mix(vec3(.47, .56, .46), vec3(.80, .79, .64),
      .18 + canopyGap * .20 + max(0.0, dot(-eye, sunVector)) * .38);
    float fog = 1.0 - exp(-pow(max(depth - 1.8, 0.0) * .038, 1.53));
    float lowHaze = (1.0 - smoothstep(.13, 1.7, world.y))
      * smoothstep(2.0, 16.0, depth) * (.12 + .041 * sin(world.x * .62 + world.z * .26));
    vec3 color = mix(lit, mist, clamp(fog + lowHaze, 0.0, 1.0));
    color = mix(color, color * vec3(.91, .99, .95), 1.0 - smoothstep(.14, .65, max(color.r, max(color.g, color.b))));
    float distantCover = 1.0 - smoothstep(32.0, 57.0, depth) * .995;
    gl_FragColor = vec4(color * distantCover, distantCover);
  }
`;

function compile(gl, type, code) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, code);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader));
  }
  return shader;
}

function cameraAt(distance, aspect, focus, zoom, passage) {
  const position = place(distance, 0, 1.5 + .043 * Math.sin(distance * 2.9));
  const next = gardenStops.find((stop) => 4 - stop.object[2] - distance > 2);
  let target = place(distance + 4.4, 0, 1.22 * Math.max(.84, Math.min(aspect, 1)));
  if (next) {
    const gap = 4 - next.object[2] - distance;
    const attention = Math.min(1, Math.max(0, (9 - gap) / 3), Math.max(0, (gap - 2) / 2));
    const eased = attention * attention * (3 - 2 * attention);
    const focusStrength = Math.min(.74, Math.max(.34, 1.08 - aspect * .8));
    target = mix(target, [next.object[0], 1.19, next.object[2]], eased * focusStrength);
  }
  if (distance > 28) {
    const nearest = chapterStops.reduce((best, scene) => Math.abs(scene.camera - distance) < Math.abs(best.camera - distance) ? scene : best);
    const emphasis = Math.exp(-Math.pow((distance - nearest.camera) / 3.45, 2));
    target = mix(target, nearest.landmark, emphasis * (aspect < .82 ? .61 : .29));
  }
  if (passage > 0) target = mix(target, entrance, passage * .27);
  if (zoom > 0) target = mix(target, focus, zoom * .38);
  const backward = unit(subtract(position, target));
  const right = unit(cross(UP, backward));
  const up = cross(backward, right);
  const view = [
    right[0], up[0], backward[0], 0,
    right[1], up[1], backward[1], 0,
    right[2], up[2], backward[2], 0,
    -dot(right, position), -dot(up, position), -dot(backward, position), 1
  ];
  const fov = aspect < .8 ? 69 : 52;
  const lens = (1 + zoom * .21 - passage * .115) / Math.tan(fov * PI / 360);
  const near = .1, far = 94;
  const projection = [
    lens / aspect, 0, 0, 0, 0, lens, 0, 0,
    0, 0, (far + near) / (near - far), -1,
    0, 0, 2 * far * near / (near - far), 0
  ];
  return { position, right, up, backward, view, projection };
}

function partitionMesh(source) {
  const stride = vertexStride;
  const bins = new Map();
  for (let offset = 6 * stride; offset < source.length; offset += stride * 3) {
    const z = (source[offset + 2] + source[offset + stride + 2] + source[offset + 2 * stride + 2]) / 3;
    const key = Math.floor((4 - z) / 12);
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push(offset);
  }
  const mesh = new Float32Array(source.length);
  mesh.set(source.subarray(0, 6 * stride));
  const ranges = [];
  let cursor = 6 * stride;
  for (const [key, triangles] of bins) {
    const first = cursor / stride;
    for (const offset of triangles) {
      mesh.set(source.subarray(offset, offset + stride * 3), cursor);
      cursor += stride * 3;
    }
    ranges.push({ key, first, count: triangles.length * 3 });
  }
  return { mesh, ranges };
}

function makeProgram(gl, vertexCode, fragmentCode) {
  const program = gl.createProgram();
  const vertex = compile(gl, gl.VERTEX_SHADER, vertexCode);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentCode);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program));
  }
  return program;
}

export function createGardenRenderer(canvas, onTextureReady = () => {}) {
  const gl = canvas.getContext("webgl", { alpha: true, antialias: true, powerPreference: "low-power" });
  if (!gl) return null;
  const program = makeProgram(gl, vertexSource, fragmentSource);
  const { mesh, ranges } = partitionMesh(buildGarden());
  const geometry = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, geometry);
  gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
  const attributes = [
    ["position", 3, 0], ["normal", 3, 12], ["tint", 3, 24], ["sway", 1, 36], ["material", 1, 40], ["texCoord", 2, 44]
  ].map(([name, size, offset]) => ({ location: gl.getAttribLocation(program, name), size, offset }));
  gl.enable(gl.DEPTH_TEST);
  gl.clearColor(0, 0, 0, 0);
  const view = gl.getUniformLocation(program, "view");
  const projection = gl.getUniformLocation(program, "projection");
  const gateCenter = gl.getUniformLocation(program, "gateCenter");
  const gateIntensity = gl.getUniformLocation(program, "gateIntensity");
  const focusCenter = gl.getUniformLocation(program, "focusCenter");
  const focusIntensity = gl.getUniformLocation(program, "focusIntensity");
  const sceneTime = gl.getUniformLocation(program, "time");
  const travelWind = gl.getUniformLocation(program, "travelWind");
  const sun = gl.getUniformLocation(program, "sunDirection");
  const eyePosition = gl.getUniformLocation(program, "eyePosition");
  const lanternCenter = gl.getUniformLocation(program, "lanternCenter");
  const lanternFlame = add(gardenStops[1].object, [0, 1.11, 0]);
  const textureNames = ["materials", "foliage", "shadowMap", "path", "plants", "natural", "stops", "features"];
  const maps = textureNames.map((name) => gl.getUniformLocation(program, name === "shadowMap" ? name : name + "Texture"));
  const shadowCenter = gl.getUniformLocation(program, "shadowCenter");
  const shadowTexel = gl.getUniformLocation(program, "shadowTexel");
  let shadowDistance = -Infinity;
  let shadowPoint = [0, 0, 0];
  const textures = loadGardenTextures(gl, () => {
    shadowDistance = -Infinity;
    onTextureReady();
  });
  const shadows = createGardenShadows(gl, makeProgram, textures, window.innerWidth < 680);
  const atmosphere = createAtmosphere(gl, makeProgram, entrance);
  function paintGeometry(distance, behind, ahead) {
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    for (const { key, first, count } of ranges) {
      if (key * 12 <= distance + ahead && (key + 1) * 12 >= distance - behind) {
        gl.drawArrays(gl.TRIANGLES, first, count);
      }
    }
  }
  return {
    render(distance, width, height, { time, zoom, inspection, burst, aperture = 1, passage = 0 }) {
      const maxDpr = width < 680 ? 1.0 : 1.35;
      const maxPixels = width < 680 ? 900000 : 1800000;
      const resolution = Math.min(window.devicePixelRatio || 1, maxDpr, Math.sqrt(maxPixels / Math.max(1, width * height)));
      const pixelWidth = Math.max(1, Math.round(width * resolution));
      const pixelHeight = Math.max(1, Math.round(height * resolution));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      const inspected = gardenStops[inspection];
      const focus = inspected ? add(inspected.object, [0, .91, 0]) : entrance;
      const camera = cameraAt(distance, width / Math.max(height, 1), focus, zoom, passage);
      const gate = Math.max(0, Math.min(1, (4.15 - distance) / .93));
      if (shadows && Math.abs(distance - shadowDistance) > 5.0) {
        shadowDistance = distance;
        shadowPoint = place(distance + 9, 0, .2);
        shadows.update(shadowPoint, geometry, () => paintGeometry(distance, 18, 33));
      }
      gl.viewport(0, 0, pixelWidth, pixelHeight);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, geometry);
      for (const { location, size, offset } of attributes) {
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, vertexStride * 4, offset);
      }
      for (const [index, name] of textureNames.entries()) {
        const texture = name === "shadowMap" ? shadows?.texture ?? null : textures[name];
        gl.activeTexture(gl.TEXTURE0 + index);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform1i(maps[index], index);
      }
      gl.uniformMatrix4fv(view, false, camera.view);
      gl.uniformMatrix4fv(projection, false, camera.projection);
      gl.uniform3fv(gateCenter, entrance);
      gl.uniform3fv(focusCenter, focus);
      gl.uniform1f(gateIntensity, gate * aperture);
      gl.uniform1f(focusIntensity, burst + zoom * .55);
      gl.uniform1f(sceneTime, time);
      gl.uniform1f(travelWind, distance);
      gl.uniform3fv(sun, sunlight);
      gl.uniform3fv(eyePosition, camera.position);
      gl.uniform3fv(lanternCenter, lanternFlame);
      gl.uniform3fv(shadowCenter, shadowPoint);
      gl.uniform1f(shadowTexel, shadows ? 1 / shadows.size : 0);
      paintGeometry(distance, 9, 62);
      for (const { location } of attributes) gl.disableVertexAttribArray(location);
      atmosphere.draw(camera, { gate, aperture, time, resolution, focus, burst });
      function project(marker) {
        const relative = subtract(marker, camera.position);
        const depth = -dot(relative, camera.backward);
        if (depth < .7) return null;
        return {
          x: .5 + .5 * dot(relative, camera.right) * camera.projection[0] / depth,
          y: .5 - .5 * dot(relative, camera.up) * camera.projection[5] / depth,
          depth
        };
      }
      return {
        stops: gardenStops.map(({ marker }) => project(marker)),
        chapters: chapterStops.map(({ landmark }) => project(add(landmark, [0, .97, .25]))),
        entrance: project(entranceMarker)
      };
    }
  };
}
