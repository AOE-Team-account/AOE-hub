import { createAtmosphere } from "./garden-atmosphere.js?v=garden-finish-weather";
import { createGardenWildlife } from "./garden-wildlife.js?v=garden-finish-weather";
import { createGardenBackdrop } from "./garden-backdrop.js?v=garden-finish-weather";
import { createGardenShadows, loadGardenTextures, seasonCover, shadowProjection, sunlight, vertexStride } from "./garden-lighting.js?v=garden-finish-weather";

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
  let seasonalMaterial;
  let wildlifeBinding;
  function random() {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const pick = (items) => items[Math.floor(random() * items.length)];
  function vertex(position, normal, tint, sway = 0, material = seasonalMaterial ?? materials.get(tint) ?? 0, uv = [0, 0]) {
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
    vertices.set(material === 17 || material === 27 ? wildlifeBinding : uv, cursor + 11);
    cursor += vertexStride;
  }
  function face(a, b, c, d, normal, tint) {
    for (const point of [a, b, c, a, c, d]) vertex(point, normal, tint);
  }
  function ellipsoid(center, radii, tint, sides = 9, rings = 6, sway = 0, shape = 0, material) {
    function surface(phi, angle) {
      const latitude = Math.sin(phi);
      const direction = [latitude * Math.cos(angle), Math.cos(phi), latitude * Math.sin(angle)];
      const quietPoles = latitude * latitude;
      const offset = center[2]*.93 + center[0]*.71;
      const contour = 1 + shape * (
        .38*Math.sin(direction[0]*3.9 + direction[1]*2.1 + offset)
        + .28*Math.cos(direction[2]*4.8 - direction[1]*2.3 - offset)
        + quietPoles*.23*Math.sin(angle*3 + phi*2.5 + offset)
        + quietPoles*.11*Math.cos(angle*5 - phi*6.1)
      );
      return add(center,direction.map((v,axis)=>v*radii[axis]*contour));
    }
    const bands = Array.from({ length:rings+1 }, (_,j) => Array.from({ length:sides+1 }, (_,i) => {
      const angle = i === sides ? 0 : i*2*PI/sides;
      const phi = j*PI/rings;
      const p = surface(phi,angle);
      if (j===0 || j===rings) {
        const slope = .005;
        const pivot = j===0 ? slope : Math.PI-slope;
        const width = subtract(surface(pivot,0),surface(pivot,Math.PI));
        const length = subtract(surface(pivot,Math.PI*.5),surface(pivot,Math.PI*1.5));
        return { p, n:unit(j===0 ? cross(length,width) : cross(width,length)) };
      }
      const v = subtract(surface(phi+.006,angle),surface(phi-.006,angle));
      const u = subtract(surface(phi,angle+.006),surface(phi,angle-.006));
      return { p, n:unit(cross(u,v)) };
    }));
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < sides; i++) {
        const a = bands[j][i], b = bands[j+1][i];
        const c = bands[j+1][i+1], d = bands[j][i+1];
        for (const point of [a, b, c, a, c, d]) vertex(point.p, point.n, tint, sway, material);
      }
    }
  }
  function spray(center, width, height, angle, tile, lean, material = 5) {
    const right = [Math.cos(angle), 0, Math.sin(angle)];
    const up = [-right[2] * lean, 1, right[0] * lean];
    const normal = unit(cross(right, up));
    const base = [tile % 2 * .5, Math.floor(tile / 2) * .5];
    const coords = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (const i of [0, 1, 2, 0, 2, 3]) {
      const [x, y] = coords[i];
      const point = add(center, add(scale(right, width * .5 * x), scale(up, height * .5 * y)));
      const uv = [base[0] + .25 + x * .246, base[1] + .25 - y * .246];
      vertex(point, normal, leafTint, .52 + y * .23, material, uv);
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
  function limb(points, thickness, tint, sides) {
    function band(index, side) {
      const axis = unit(subtract(points[Math.min(points.length - 1, index + 1)], points[Math.max(0, index - 1)]));
      const across = unit(cross(axis, Math.abs(axis[1]) > .97 ? [1, 0, 0] : UP));
      const around = side * 2 * PI / sides;
      const normal = add(scale(across, Math.cos(around)), scale(cross(axis, across), Math.sin(around)));
      const ridge = 1 + .10 * Math.sin(around * 5 + index * .7) + .07 * Math.cos(around * 3 - index);
      return [add(points[index], scale(normal, thickness[index] * ridge)), normal];
    }
    for (let index = 1; index < points.length; index++) {
      for (let side = 0; side < sides; side++) {
        const a = band(index - 1, side), b = band(index - 1, side + 1);
        const c = band(index, side + 1), d = band(index, side);
        for (const [point, normal] of [a, b, c, a, c, d]) vertex(point, normal, tint, 0, seasonalMaterial ?? 1);
      }
    }
  }
  function flower(x, y, z, height, tint, material = 13) {
    const tile = tint[0] > .88 && tint[2] < .47 ? 3 : tint[1] < .62
      ? (tint[2] > tint[0] ? 1 : 2) : 0;
    const kind = material === 19 ? 33 : material === 24 ? 32 : 34;
    const angle = random() * PI * 2;
    bloom([x,y,z], height*.91+.109, tile, angle, kind);
  }

  function bloom(base, height, tile, angle, kind) {
    const width = height*(.51+random()*.21);
    const yaw = angle + .22*Math.sin(base[2]);
    relief(base,width,height,yaw,tile,kind,width*.095,.43,height*.08);
    if (height > .56) {
      const duplicate = add(base,[Math.cos(yaw)*width*.17,0,Math.sin(yaw)*width*.10]);
      relief(duplicate,width*.68,height*.91,yaw+1.18,tile,kind,width*.08,.40,height*.09);
    }
  }
  function grass(x, z, height, tint) {
    for (let i = 0; i < 5; i++) {
      const angle = random() * PI * 2;
      const side = [Math.cos(angle), 0, Math.sin(angle)];
      const foot = [x + (random() - .5) * .16, .012, z + (random() - .5) * .16];
      const base = scale(side, .034);
      const tip = add(foot, [side[0] * height * .66, height * (.53 + random() * .46), side[2] * height * .66]);
      const hardy = i % 4 === 0 && Math.sin(x * 7.1 + z * 5.2) > .15;
      const kind = hardy ? 29 : 14;
      vertex(subtract(foot, base), UP, tint, 0, kind);
      vertex(add(foot, base), UP, tint, 0, kind);
      vertex(tip, UP, mix(tint, clay.cream, .27), .4, kind);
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
          const direction = unit(add(scale(across,side),scale(outward,.37+t*.43)));
          const edge = unit(cross(UP,direction));
          const tip = add(point,add(scale(direction,span*1.71),[0,-span*.17,0]));
          const green = mix(clay.stem, clay.leaf, .32 + t * .56);
          const center = add(mix(point,tip,.47),[0,span*.15,0]);
          const outline = [point,add(mix(point,tip,.25),scale(edge,span*.20)),
            add(mix(point,tip,.63),scale(edge,span*.24)),tip,
            add(mix(point,tip,.67),scale(edge,-span*.18)),add(mix(point,tip,.29),scale(edge,-span*.19))];
          for (let k=0;k<outline.length;k++) {
            const a = outline[k], b = outline[(k+1)%outline.length];
            const normal = unit(add(UP,scale(edge,k<3?-.25:.31)));
            vertex(center,normal,green,.57,14);
            vertex(a,normal,mix(green,clay.cream,k===3?.15:.04),.68,14);
            vertex(b,normal,scale(green,.90),.68,14);
          }
        }
      }
    }
  }
  function mushroom(x, y, z, size, tint) {
    const lean = (random() - .5) * size * .21;
    const base = [x,y,z], underside = [x+lean,y+size*.57,z+.026*size];
    const cream = color(0xbfb09a);
    seasonalMaterial = 28;
    limb([base, mix(base, underside, .39), add(underside,[0,-size*.05,0]), underside],
      [size*.123,size*.090,size*.067,size*.073], cream,14);
    seasonalMaterial = undefined;
    const profile = [[.01,.245],[.13,.231],[.25,.191],[.34,.117],[.397,.039],[.393,-.014],[.32,-.047],[.12,-.043],[.008,-.032]];
    function cap(ring, sector) {
      const [radius, rise] = profile[ring];
      const angle = sector * PI / 12;
      const oval = 1 + .073*Math.cos(angle*3+z) + .041*Math.cos(angle*7);
      const point = add(underside, scale([Math.cos(angle)*radius*oval, rise+Math.sin(angle*4)*radius*.039, Math.sin(angle)*radius*oval*.93],size));
      const normal = unit([Math.cos(angle)*(ring === 5 ? .91 : radius*1.6), ring < 5 ? 1 : -.75, Math.sin(angle)*radius*1.6]);
      return [point,normal];
    }
    for (let ring = 1; ring < profile.length; ring++) {
      for (let i = 0; i < 24; i++) {
        const a=cap(ring-1,i), b=cap(ring-1,i+1), c=cap(ring,i+1), d=cap(ring,i);
        const undersideBand = ring > 5;
        const colorBand = undersideBand ? scale(cream,i%2===0?.87:1.06) : mix(tint,cream,ring===5?.34:.10);
        for (const [point,normal] of [a,b,c,a,c,d]) vertex(point,normal,colorBand,0,undersideBand?28:26);
      }
    }
  }
  function tree(distance, offset, size) {
    const ground = bank(distance, offset);
    const [x, , z] = place(distance, offset);
    const silhouette = Math.floor(random() * 3);
    const height = size * [1.35, 1.85, 1.13][silhouette];
    const reach = size * [.53, .30, .65][silhouette];
    const trunkWidth = size * [.105, .065, .12][silhouette];
    const lean = (random() - .5) * size * .69;
    const twist = (random() - .5) * size * .46;
    const bark = [clay.bark, color(0x82796d), color(0x6d5140)][silhouette];
    const trunk = (t) => [x + lean * t + twist * Math.sin(PI * t), ground + height * t,
      z + twist * t * t + .11 * Math.sin(PI * t)];
    const trunkBands = [-.025, .065, .20, .39, .60, .80, 1];
    limb(trunkBands.map(trunk), trunkBands.map(t => trunkWidth * (.035 + Math.pow(1 - t, 1.48))), bark, 12);
    for (let root = 0; root < 4; root++) {
      const angle = root * 1.57 + z * .07;
      const radial = [Math.cos(angle), 0, Math.sin(angle)];
      limb([trunk(.07), add(trunk(.015), scale(radial, trunkWidth * 1.65)),
        add([x, ground - .024, z], scale(radial, trunkWidth * (2.8 + random() * 1.4)))],
      [trunkWidth * .51, trunkWidth * .31, .005], bark, 6);
    }
    const near = Math.abs(offset) < 6.8;
    for (let index = 0; index < 7; index++) {
      const level = .28 + index * .078 + random() * .093;
      const angle = index * 2.399 + z * .73;
      const radial = [Math.cos(angle), 0, Math.sin(angle)];
      const across = [-radial[2], 0, radial[0]];
      const origin = trunk(level);
      const extent = reach * (1.23 - level * .68) * (.75 + random() * .59);
      const rise = size * ([.24, .19, .10][silhouette] + random() * .17);
      const joint = add(origin, add(scale(radial, extent * .52), [0, rise * .43, 0]));
      const end = add(joint, add(scale(radial, extent * .49), add(scale(across, extent * .18), [0, rise * .52, 0])));
      const tip = add(end, add(scale(radial, extent * .27), [0, rise * .44, 0]));
      const girth = trunkWidth * (.38 - index * .032);
      limb([origin, joint, end, tip], [girth, girth * .65, girth * .34, .003], bark, 7);
      for (const side of [-1, 1]) {
        const fork = mix(joint, end, .42 + random() * .37);
        const bend = add(fork, add(scale(radial, extent * .22), add(scale(across, side * extent * .31), [0, rise * .30, 0])));
        const twig = add(bend, add(scale(across, side * extent * .18), [0, rise * .47, 0]));
        limb([fork, bend, twig], [girth * .40, girth * .21, .002], bark, 5);
        if (near) {
          const twiglet = add(bend, add(scale(radial, extent * .33), [0, rise * .61, 0]));
          limb([bend, mix(bend, twiglet, .48), twiglet], [.008, .005, .0015], bark, 4);
        }
        const crown = extent * (.67 + random() * .37);
        const center = add(twig, [0, size * .12, 0]);
        spray(center, crown * 1.70, crown * 1.16, angle + side * .8, 0, side * .38, 12);
        spray(center, crown * 1.38, crown * 1.05, angle + side * 2.1, 0, side * .69, 12);
        if (near && distance < 37 && index % 2 === 0) {
          ellipsoid(twig, [.062, .038, .051], color(0xf0bdc0), 6, 4, .35, .27, 19);
        }
      }
      spray(add(tip, [0, size * .09, 0]), reach * 1.37, reach * .97, angle, 0, .29, 12);
    }
    return {
      trunk,
      surface: trunkBands.map(t => ({
        position: trunk(t),
        radius: trunkWidth * (.035 + Math.pow(1 - t, 1.48))
      }))
    };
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
    if (random() < .105) mushroom(x, .015, z, .32 + random() * .23, clay.rust);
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
  const snow = color(0xe5edf1);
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
        pick(clay.stone), 23, 15, 0, .41);
      ellipsoid([x - .08, y + height * 1.04, z + .05], [.29, height * .27, .21], pick(clay.moss), 22, 13, 0, .25);
      ellipsoid([x - .068, y + height * 1.21, z + .062], [.29, .052 + height * .116, .25], snow, 25, 16, 0, .19, 21);
      ellipsoid([x + .23, y + .003, z - .08], [.51, .060, .32], snow, 23, 15, 0, .27, 21);
    }
  }
  // Irregular clusters of woodland fungi grow at the base of the banks.
  for (const [d, offset] of [[3.6, -1.85], [16.8, 1.77], [29.2, -1.85], [41.6, 2.1], [67.3, -2.03], [81.1, 1.9]]) {
    for (let i = 0; i < 4; i++) {
      const at = d + i * .15, across = offset + Math.sin(i * 2.4) * .19;
      const y = bank(at, across), size = .19 + random() * .22;
      const [x, , z] = place(at, across);
      mushroom(x,y,z,size,pick([color(0xa0643c),color(0xbb8750),color(0x927557)]));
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

  const pineTints = [0x254837, 0x365741, 0x45654b, 0x5e7758].map(color);
  const ornaments = [0xffc06a, 0xc65436, 0xe6d19a].map(color);
  for (const [distance, offset, size] of [[9.8, 2.53, 1.26], [15.6, -2.9, .98], [22.4, 2.77, 1.20], [30.9, -3.05, 1.11], [38.6, -3.85, 1.08]]) {
    const [x, y, z] = place(distance, offset, bank(distance, offset));
    const crown = size * (2.32 + random() * .29);
    seasonalMaterial = 15;
    limb([[x, y - .05, z], [x, y + crown * .53, z], [x - .05, y + crown, z]],
      [size * .074, size * .038, .004], clay.bark, 9);
    for (let index = 0; index < 63; index++) {
      const level = (index + 1) / 64;
      const angle = index * 2.399;
      const radial = [Math.cos(angle), 0, Math.sin(angle)];
      const across = [-radial[2], 0, radial[0]];
      const length = size * (.76 + random() * .29) * Math.pow(1 - level, .89);
      const from = [x - .04 * level, y + crown * (.13 + level * .85), z];
      const middle = add(from, add(scale(radial, length * .57), [0, -length * .25, 0]));
      const tip = add(middle, add(scale(radial, length * .43), [0, length * .10, 0]));
      limb([from, middle, tip], [.018 * (1 - level) + .003, .009, .002], pineTints[0], 5);
      for (let j = 1; j <= 7; j++) {
        const base = j <= 4 ? mix(from, middle, j / 4) : mix(middle, tip, (j - 4) / 3);
        const span = length * (.39 - j * .042);
        for (const side of [-1, 1]) {
          const branchlet = add(base, add(scale(across, side * span), add(scale(radial, length * .24), [0, -span * .13, 0])));
          for (let k = 0; k < 9; k++) {
            const needle = mix(base, branchlet, k * .112);
            const apex = add(needle, add(scale(across, side * span * (.68 - k * .051)),
              add(scale(radial, length * (.18 + random() * .14)), [0, length * (.045 + random() * .16), 0])));
            const tint = pick(pineTints);
            const narrow = scale(radial, length * .043 + .003);
            const normal = unit(add(UP, add(scale(across, side * .44), scale(radial, -.29))));
            for (const p of [subtract(needle, narrow), add(needle, narrow), apex]) vertex(p, normal, tint, .12, 23);
          }
        }
        if (j > 2 && (index + j) % 4 === 0) {
          ellipsoid(add(base, [0, length * .081, 0]), [span * .78 + length * .059, length * .046, span * .67 + length * .053],
            snow, 8, 5, 0, .13, 21);
        }
      }
      if (index % 4 === 0 && level < .88) {
        ellipsoid(add(tip, [0, -.007, 0]), [.020, .026, .020], ornaments[index % 3], 8, 5, 0, 0, 16);
        if (index % 8 === 0) {
          const ball = add(tip, [0, -.071, 0]);
          tube(tip, ball, .003, .003, ornaments[2], 5);
          ellipsoid(ball, [.036, .039, .036], ornaments[(index + 1) % 3], 10, 7, 0, .02, 25);
        }
      }
    }
    seasonalMaterial = undefined;
  }
  for (const [distance, offset, size] of [[6.7,-2.18,.86], [20.5,2.36,1], [30.5,2.45,.78]]) {
    const [x, y, z] = place(distance, offset, bank(distance, offset));
    const s = size;
    const felt = color(0x303b36), wool = color(0x9c392b), coal = color(0x352f2c);
    seasonalMaterial = 15;
    ellipsoid([x, y + s*.27, z], [s*.43, s*.37, s*.42], snow, 36, 24, 0, .105, 22);
    ellipsoid([x+.026, y+s*.72, z], [s*.30, s*.29, s*.30], snow, 34, 22, 0, .094, 22);
    ellipsoid([x+.011, y+s*1.085, z+.023], [s*.22, s*.225, s*.221], snow, 32, 21, 0, .078, 22);
    tube([x,y+s*1.259,z], [x,y+s*1.297,z], s*.275, s*.262, felt, 19);
    tube([x,y+s*1.288,z], [x-.045,y+s*1.49,z], s*.165, s*.139, felt, 18);
    tube([x,y+s*1.304,z], [x-.012,y+s*1.352,z], s*.17, s*.162, wool, 18);
    ellipsoid([x,y+s*.933,z], [s*.269,s*.064,s*.257], wool, 19, 8);
    ellipsoid([x+s*.14,y+s*.80,z+s*.25], [s*.065,s*.156,s*.039], wool, 14, 8, 0, .08);
    for (const stripe of [.921,.939,.954]) {
      for (let step = 0; step < 17; step++) {
        const angle = step*PI/16;
        const stitch = (a) => [x+Math.cos(a)*s*.267,y+s*stripe,z+Math.sin(a)*s*.256];
        limb([stitch(angle),stitch(angle+.15)], [s*.0045,s*.0045], color(0xb45e49), 4);
      }
    }
    for (let i = 0; i < 6; i++) {
      const xx = x + s*(.103+i*.015);
      limb([[xx,y+s*.669,z+s*.268],[xx-.008,y+s*(.625+random()*.015),z+s*.269]],
        [s*.006,s*.002], wool, 5);
    }
    for (const side of [-1, 1]) {
      ellipsoid([x+side*s*.090,y+s*1.132,z+s*.211], [s*.027,s*.024,s*.019], coal, 9, 6, 0, .14);
      const elbow = [x+side*s*.39,y+s*.84,z-s*.025];
      const finger = [x+side*s*.58,y+s*.99,z+s*.016];
      limb([[x+side*s*.24,y+s*.76,z], elbow, finger], [s*.024,s*.018,s*.006], clay.bark, 7);
      limb([elbow, add(finger,[-side*s*.06,s*.084,-s*.041])], [s*.012,s*.003], clay.bark, 5);
    }
    for (let i = -2; i <= 2; i++) {
      ellipsoid([x+i*s*.035,y+s*(1.015+i*i*.008),z+s*(.218-i*i*.007)], [s*.014,s*.013,s*.012], coal, 7, 5);
    }
    for (const h of [.53,.66,.79]) ellipsoid([x-.017,y+s*h,z+s*.274], [s*.023,s*.024,s*.018], coal, 8, 6);
    limb([[x,y+s*1.078,z+s*.194],[x-.008,y+s*1.071,z+s*.288],[x-.021,y+s*1.058,z+s*.36]],
      [s*.044,s*.024,s*.003], color(0xd58b43), 9);
    seasonalMaterial = undefined;
  }
  const fur = color(0x8f5c43), chest = color(0xc4ac90), eye = color(0x29221e);
  const ear = color(0xb78266), tail = color(0x774632);
  const { trunk: climberTrunk, surface: climbSurface } = tree(24.4, 2.85, 2.12);
  const climbStart = climberTrunk(.03);
  const climbEnd = climberTrunk(.57);
  for (const [index, distance] of [8.8, 16.4, 24.4, 29.9].entries()) {
    const [x, , z] = place(distance);
    const scaleBody = index === 1 ? .80 : .92;
    const body = (at, radii, tint, sides = 17, rings = 10, shape = .06) =>
      ellipsoid(add([x, 0, z], scale(at, scaleBody)), scale(radii, scaleBody), tint, sides, rings, 0, shape);
    seasonalMaterial = 17;
    const mode = index === 2 ? 2 : index % 2;
    wildlifeBinding = [distance, 10 * mode];
    body([-.10,.18,0], [.163,.137,.105], fur);
    body([.045,.197,0], [.192,.104,.097], fur);
    body([.139,.180,0], [.122,.085,.082], chest);
    body([.223,.248,0], [.101,.091,.074], fur);
    body([.294,.223,0], [.059,.043,.051], chest, 15, 9);
    body([.334,.227,0], [.021,.018,.023], eye, 13, 8);
    for (const side of [-1, 1]) {
      body([.247,.265,side*.059], [.024,.026,.013], chest, 13, 8);
      body([.255,.266,side*.067], [.018,.019,.012], eye, 14, 8);
      body([.262,.273,side*.075], [.005,.004,.003], clay.cream, 8, 5);
      body([.187,.323,side*.052], [.026,.051,.023], fur, 14, 8);
      body([.199,.332,side*.060], [.012,.031,.012], ear, 10, 7);
      const paw = side === 1 ? 1 : 2;
      wildlifeBinding = [distance, mode * 10 + paw];
      body([.127,.100,side*.063], [.059,.063,.028], fur, 14, 9);
      body([.161,.045,side*.065], [.063,.024,.026], scale(fur,.86), 12, 7);
      wildlifeBinding = [distance, mode * 10 + paw + 2];
      body([-.112,.130,side*.077], [.099,.103,.040], fur, 17, 10);
      body([-.055,.050,side*.087], [.084,.026,.027], scale(fur,.83), 13, 8);
    }
    wildlifeBinding = [distance, mode * 10 + 5];
    const tailNodes = [[-.214,.18,0],[-.30,.24,-.01],[-.36,.33,-.02],[-.37,.46,-.017],[-.29,.55,0],[-.19,.575,.018],[-.103,.55,.025]];
    limb(tailNodes.map(point => add([x,0,z], scale(point,scaleBody))), [.039,.066,.085,.091,.081,.056,.003],
      tail, 18);
    seasonalMaterial = undefined;
  }

  const robin = color(0x776b5a), breast = color(0xac633d), feather = color(0x534c43), bill = color(0x685038);
  function songbird(center, size, flightDistance) {
    const at = (point) => add(center, scale(point, size));
    const bird = (point, radii, tint, sides = 12, rings = 8) =>
      ellipsoid(at(point), scale(radii, size), tint, sides, rings, 0, .038);
    seasonalMaterial = flightDistance === undefined ? 31 : 27;
    wildlifeBinding = [flightDistance, 0];
    bird([-.026,.085,0], [.116,.079,.069], robin);
    bird([.047,.086,0], [.073,.073,.06], breast);
    bird([.066,.163,0], [.053,.053,.049], robin);
    bird([.103,.158,.001], [.032,.037,.035], breast);
    tube(at([.105,.145,0]), at([.161,.141,0]), .016*size, .001, bill, 8);
    bird([-.145,.057,0], [.095,.020,.032], feather);
    for (const side of [-1, 1]) {
      wildlifeBinding = [flightDistance, 0];
      bird([.094,.172,side*.038], [.010,.011,.007], eye, 8, 5);
      wildlifeBinding = [flightDistance, side];
      if (flightDistance === undefined) {
        bird([-.053,.099,side*.048], [.090,.030,.026], feather);
      } else {
        const root = [-.011,.097,side*.03];
        const shoulder = [.014,.092,side*.141];
        for (let i = 0; i < 7; i++) {
          const t = i / 7;
          const shaft = mix(root, shoulder, .16 + .84 * t);
          const tip = [-.126 + t*.075,.083,side*(.135 + t*.135)];
          const inner = add(shaft,[-.026,0,0]);
          const outer = add(tip,[-.018,0,-side*.014]);
          const tint = mix(feather,robin,.20 + t*.26);
          for (const point of [shaft,inner,outer,shaft,outer,tip]) vertex(at(point), UP, tint, 0, 27);
        }
      }
    }
    seasonalMaterial = undefined;
  }
  const nests = [];
  for (const [distance, offset, spread] of [[10.1,2.42,1.85], [20.2,-2.43,2.04], [30.6,2.34,1.91]]) {
    const { trunk } = tree(distance, offset, spread);
    const fork = trunk(.42);
    const inward = -Math.sign(offset);
    const center = add(fork, [inward*.67,.135,.37]);
    limb([trunk(.34), add(fork,[inward*.39,.07,.23]), add(center,[inward*.21,.025,.095])],
      [.064,.036,.006], clay.bark, 8);
    seasonalMaterial = 31;
    const perch = add(center,[inward*.245,.066,.066]);
    nests.push({ nest:add(center,[0,-.014,.064]), perch, distance:distance-1.1 });
    for (let i = 0; i < 69; i++) {
      const angle = i * 2.399;
      const radius = .075 + (i % 9) * .016;
      const strand = (a, y) => add(center, [Math.cos(a)*radius,y,Math.sin(a)*radius*.86]);
      const h = .056 + .59 * (radius - .075) + (random() - .5) * .046;
      limb([strand(angle,h-.025), strand(angle+.47,h), strand(angle+.99,h+.008)],
        [.006,.005,.002], pick([clay.bark,clay.wood,color(0xa78d65)]), 4);
    }
    ellipsoid(add(center,[0,.028,0]), [.163,.06,.136], color(0x786044), 14, 8, 0, .21);
    for (let i = -1; i <= 1; i++) {
      const nestling = add(center,[i*.071,.107+i*i*.011,(1-Math.abs(i))*.019]);
      ellipsoid(nestling,[.042,.045,.040],color(0x907e6c),13,8,0,.10);
      ellipsoid(add(nestling,[.017,.035,.013]),[.027,.028,.027],color(0xaa946f),12,8,0,.095,30);
      ellipsoid(add(nestling,[.041,.044,.024]),[.014,.008,.018],color(0xe4bd60),10,6,0,0,30);
      ellipsoid(add(nestling,[.047,.046,.032]),[.008,.004,.010],eye,8,5,0,0,30);
    }
    seasonalMaterial = undefined;
    if (distance < 22) {
      const flight = place(distance-1.1, 0, 1.37);
      songbird(flight, .95, distance-1.1);
    }
    songbird(perch, .82);
  }
  const birdStations = [];
  for (const [distance, offset, size] of [[14.0, 2.12, 1.74], [27.2, -2.32, 1.91]]) {
    const { trunk } = tree(distance, offset, size);
    const inward = -Math.sign(offset);
    const fork = trunk(.34);
    const perch = add(fork, [inward * .82, .13, .28]);
    limb([trunk(.30), add(fork, [inward * .43, .08, .17]), add(perch, [inward * .18, -.026, .05])],
      [.054,.036,.006], clay.bark, 9);
    birdStations.push({ perch, inward });
  }
  const hummingbirdFlowers = [];
  for (const [distance, offset] of [[7.1, 1.73], [21.8, -1.76], [29.1, 1.68]]) {
    const [x,y,z] = place(distance,offset,bank(distance,offset));
    for (let i = 0; i < 5; i++) {
      flower(x+Math.sin(i*2.4)*.23,y,z+Math.cos(i*2.4)*.17,.43+(i%3)*.078,color(0xcd6e87));
    }
    hummingbirdFlowers.push([x,y+.55,z+.07]);
  }
  const beeFlowers = [];
  for (const [distance, side, breadth, depth] of [[6.0,1,1.33,3.9],[8.1,-1,1.82,4.2],[11.7,-1,1.32,3.9],
    [14.9,1,1.92,4.8],[19.8,1,1.52,4.3],[23.1,-1,1.84,5.0],[29.7,1,1.92,4.3],
    [38.6,-1,2.70,4.3],[47.8,1,2.5,5.1],[60.1,-1,2.7,5.3],[72.6,1,2.12,4.5],[82.3,-1,2.65,4.4]]) {
    for (let k = 0; k < 8; k++) {
      const at = distance+(random()-.5)*depth, across = side*(1.46+random()*breadth);
      const tile = (k+Math.floor(random()*4))%4;
      for (let j = 0; j < 11; j++) {
        const d = at+(random()-.5)*1.27;
        const offset = across+side*(random()-.5)*1.19;
        if (Math.abs(offset)<1.42) continue;
        const [x,y,z] = place(d,offset,bank(d,offset));
        const height = .26 + random()*.57;
        bloom([x,y,z],height,tile,random()*2*PI,32);
        if (j===0 && k%2===0) beeFlowers.push([x,y+height+.04,z]);
      }
    }
  }
  const autumnLeaves = [0xa74324, 0xc15c29, 0xd88e36, 0xddaf4c].map(color);
  function fallenLeaf(center, size, angle, tint) {
    const length = [Math.sin(angle) * size * 1.75, 0, Math.cos(angle) * size * 1.75];
    const width = [Math.cos(angle) * size, 0, -Math.sin(angle) * size];
    const ridge = add(center, [0, size * .19, 0]);
    const contour = [[-1,0],[-.46,.73],[0,1],[.62,.68],[1,0],[.42,-.77],[0,-1],[-.54,-.62]]
      .map(([along, across]) => add(center, add(scale(length, along), scale(width, across))));
    for (let i = 0; i < contour.length; i++) {
      const faceTint = i < 4 ? tint : scale(tint, .81);
      for (const point of [ridge, contour[i], contour[(i + 1) % contour.length]]) vertex(point, UP, faceTint, 0, 20);
    }
  }
  for (let d = 2; d < 96; d += .125) {
    const drift = .52 + .48 * Math.sin(d*.67) * Math.sin(d*.26+1.28);
    for (let i = 0; i < 5; i++) {
      const banked = i >= 2;
      const offset = (random() < .5 ? -1 : 1) * (banked ? .59 + random() * .93 : random() * .81);
      const at = d + (random()-.5)*.18;
      const [x,y,z] = place(at,offset,Math.max(pathHeight(at,offset),bank(at,offset))+.008+random()*.017*drift);
      fallenLeaf([x,y,z], .022 + random()*.035, random()*PI*2, pick(autumnLeaves));
    }
  }
  for (const [index, landmark] of landmarks.entries()) {
    const [x,,z] = landmark.point;
    for (let i = 0; i < 16; i++) {
      const angle = i * 2.399 + index;
      const radius = .45 + (i % 6) * .15;
      const xx = x + Math.cos(angle) * radius, zz = z + .27 + Math.sin(angle) * radius * .52;
      const d = 4 - zz;
      const offset = xx - pathX(d);
      const floor = Math.max(pathHeight(d, offset), bank(d, offset));
      fallenLeaf([xx, floor + .021, zz], .045 + random() * .040, angle, pick(autumnLeaves));
      if (i < 8) flower(xx, floor, zz, .12 + random() * .17, pick([clay.cream, clay.lilac, color(0xca7791)]), i % 2 === 0 ? 19 : 24);
      if (i % 5 === 0) ellipsoid([xx, floor + .022, zz], [.25, .081, .19], snow, 13, 8, 0, .15, 21);
    }
  }

  return { vertices: vertices.subarray(0, cursor), climbStart, climbEnd, climbSurface, nests, birdStations, hummingbirdFlowers, beeFlowers };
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
  uniform vec3 climbStart;
  uniform vec3 climbEnd;
  varying vec3 surface;
  varying vec3 world;
  varying vec3 base;
  varying float depth;
  varying mediump float surfaceKind;
  varying mediump vec2 atlasUV;
  varying mediump vec3 shadowPoint;
  varying mediump vec3 originalPosition;
  ${shadowProjection}
  vec2 rotatePair(vec2 p, float angle) {
    float c = cos(angle), s = sin(angle);
    return vec2(c*p.x - s*p.y, s*p.x + c*p.y);
  }
  float trailCenter(float d) {
    return 1.65*sin(d*.24) - .8*sin(d*.47);
  }
  void main() {
    float pulse = sin(position.z * .41 + position.x * .6 + time * 1.25 + travelWind * .4);
    vec3 animated = position + vec3(pulse * .078, pulse * .025, pulse * .037) * sway;
    vec3 facing = normal;
    if (material == 17.0) {
      float mode = floor(texCoord.y / 10.0);
      float part = mod(texCoord.y, 10.0);
      float d = texCoord.x;
      vec3 origin = vec3(trailCenter(d), 0.0, 4.0-d);
      vec3 local = position - origin;
      float phase = fract((time + d*.43) * .16);
      float stride = time * (mode < 1.5 ? 16.0 : 20.0);
      float going = step(.5, phase);
      float run = smoothstep(.055,.43,phase) - smoothstep(.565,.94,phase);
      float pace = smoothstep(.02,.24,run) * (1.0 - smoothstep(.77,1.0,run));
      if (mode > 1.5) pace = .84;
      if (part > .5 && part < 4.5) {
        float foreleg = step(part,2.5);
        float gait = stride - foreleg * 1.56 + mod(part,2.0)*.39;
        vec2 pivot = mix(vec2(-.119,.144), vec2(.122,.153), foreleg);
        local.xy = pivot + rotatePair(local.xy - pivot, sin(gait)*pace*.55);
      } else if (part > 4.5) {
        vec2 pivot = vec2(-.193,.17);
        local.xy = pivot + rotatePair(local.xy - pivot, (sin(stride*.56)*.20 + .064)*pace);
      }
      float bob = pow(max(0.0, sin(stride-.54)), 2.0) * pace * .083;
      if (mode < 1.5) {
        float direction = mix(1.0,-1.0,mod(mode+going,2.0));
        float across = mix(-1.91, 1.91, mix(run,1.0-run,mode));
        float slope = .14*pow(max(0.0, abs(across)-1.18),1.35);
        local.xy = rotatePair(local.xy, .075*sin(stride)*pace);
        local.xz = rotatePair(local.xz, direction > 0.0 ? -.18 : 2.96);
        facing.xz = rotatePair(facing.xz, direction > 0.0 ? -.18 : 2.96);
        animated = origin + local + vec3(across, .014+slope+bob, .21*sin(run*3.1416));
      } else {
        float ascent = smoothstep(.10,.51,phase) - smoothstep(.62,.98,phase);
        float pitch = mix(1.40,-1.40,smoothstep(.53,.61,phase));
        local.xy = rotatePair(local.xy,pitch);
        facing.xy = rotatePair(facing.xy,pitch);
        animated = mix(climbStart, climbEnd, ascent) + local + vec3(-.063,bob*.37,.13);
      }
    } else if (material == 27.0) {
      float orbit = time*.84 + texCoord.x*.39;
      float side = texCoord.y;
      vec3 origin = vec3(trailCenter(texCoord.x),1.37,4.0-texCoord.x);
      vec3 local = position - origin;
      float flap = (.34 + .66*smoothstep(-.2,.8,sin(orbit*2.0))) * sin(time*27.0);
      local.yz = rotatePair(local.yz,-side*flap*.91);
      local.xz = rotatePair(local.xz,atan(.56*cos(orbit),-sin(orbit)));
      animated = origin + local + vec3(1.63*cos(orbit),.33+.37*sin(orbit*1.71),.91*sin(orbit));
    } else if (material == 30.0) {
      float attention = pow(max(0.0,sin(time*3.1+position.x*7.5)),2.5);
      animated.y += attention*.016;
      animated.z += attention*.010;
    }
    vec4 eye = view * vec4(animated, 1.0);
    depth = -eye.z;
    surface = facing;
    world = animated;
    base = tint;
    surfaceKind = material;
    atlasUV = texCoord;
    originalPosition = position;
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
  varying mediump vec3 originalPosition;
  uniform vec4 seasons;
  uniform float photoWildlife;
  uniform vec4 weather;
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
  ${seasonCover}

  vec3 sampleMaterial(vec2 coordinate, vec2 quadrant) {
    vec2 repeatUV = 1.0 - abs(fract(coordinate * .5) * 2.0 - 1.0);
    return texture2D(materialsTexture, quadrant + .009 + repeatUV * .482).rgb;
  }

  vec3 sampleGravel(vec2 coordinate) {
    vec2 tile = 1.0 - abs(fract(coordinate * .5) * 2.0 - 1.0);
    return texture2D(pathTexture, vec2(.002, .003) + tile * vec2(.496,.994)).rgb;
  }

  vec3 sampleLeafCarpet(vec2 coordinate) {
    vec2 tile = 1.0 - abs(fract(coordinate * .5) * 2.0 - 1.0);
    return texture2D(pathTexture, vec2(.502, .003) + tile * vec2(.496,.994)).rgb;
  }

  float woodlandNoise(vec2 p) {
    vec2 cell = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = seasonHash(vec3(cell, 5.0)), b = seasonHash(vec3(cell + vec2(1.0, 0.0), 5.0));
    float c = seasonHash(vec3(cell + vec2(0.0, 1.0), 5.0)), d = seasonHash(vec3(cell + 1.0, 5.0));
    return mix(mix(a,b,f.x), mix(c,d,f.x), f.y);
  }
  float driftField(vec2 p) {
    vec2 warped = p + vec2(woodlandNoise(p*.78), woodlandNoise(p*.69+11.2))*.63;
    return woodlandNoise(warped*1.31)*.67 + woodlandNoise(warped*4.35)*.33;
  }

  float snowRibbon(float height, float ridge, float width) {
    return 1.0 - smoothstep(width*.58,width,abs(height-ridge));
  }

  vec3 landmarkWeather(vec3 source, vec2 uv, float kind) {
    vec2 local = fract(uv*2.0);
    float detail = woodlandNoise(uv*vec2(91.0,177.0));
    float tint = woodlandNoise(uv*vec2(21.0,29.0));
    float grey = dot(source,vec3(.24,.64,.12));
    float foliage = smoothstep(-.016,.082,source.g-source.r*.84)
      * smoothstep(.009,.105,source.g-source.b*.93);
    if (kind == 8.0 && uv.y < .5) {
      if (uv.x < .5) foliage *= smoothstep(.49,.61,local.y);
      else foliage *= 1.0 - (1.0-smoothstep(.48,.60,local.y))
        * smoothstep(.30,.41,local.x) * (1.0-smoothstep(.61,.70,local.x));
    }
    float golden = smoothstep(.18,.73,tint);
    vec3 leafColor = mix(vec3(.37,.089,.035),vec3(.86,.61,.17),golden);
    source = mix(source,leafColor*(.44+grey*.97),seasons.z*foliage*.96);
    float cover = 0.0;
    if (seasons.w + weather.z > .005) {
      vec3 deadIvy = mix(vec3(.24,.24,.20),vec3(.43,.39,.32),grey);
      source = mix(source,deadIvy,seasons.w*foliage*.86);
      vec2 upward = vec2(0.0,.019+detail*.013);
      float above = kind == 9.0 ? texture2D(featuresTexture,uv-upward).a : texture2D(stopsTexture,uv-upward).a;
      float shoulders = 1.0 - smoothstep(.34,.92,above);
      float tread = local.y+(detail-.5)*.022+(tint-.5)*.018;
      if (kind == 9.0) {
        if (uv.y < .5) {
          float roof = 1.0-smoothstep(.164,.27,tread);
          float rail = uv.x < .5 ? snowRibbon(tread,.565,.038)*.63+snowRibbon(tread,.742,.025)*.57
            : snowRibbon(tread,.202,.070)*.85;
          cover = max(roof,rail)*(.66+.34*tint);
        } else if (uv.x > .5) {
          cover = max(1.0-smoothstep(.091,.177,tread),
            max(snowRibbon(tread,.473,.052),snowRibbon(tread,.616,.033)))*(.55+.43*tint);
        } else {
          cover = max(shoulders*.86,snowRibbon(tread,.572,.046)*.61);
        }
      } else {
        cover = shoulders*.78 * (.42+foliage*.58);
      }
      float cold = clamp(seasons.w*.95+weather.z*.37,0.0,1.0);
      cover = max(cover,shoulders*foliage*.82);
      cover = max(cover,smoothstep(.80,.98,tread)*foliage*.66);
      float warmMetal = smoothstep(.12,.31,source.r-source.b)*smoothstep(.50,.87,source.r);
      vec3 powder = mix(vec3(.56,.66,.72),vec3(.94,.97,1.0),.56+detail*.38);
      source = mix(source,powder,cold*clamp(cover,0.0,1.0)*(1.0-.80*warmMetal));
    }
    return source;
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
    float softness = 1.0 + weather.x*.75 + weather.y*.42;
    float taps = shadowTap(vec2(0.0), compare) * 2.0;
    taps += shadowTap(vec2(1.55, .43)*softness, compare) + shadowTap(vec2(-1.48, -.30)*softness, compare);
    taps += shadowTap(vec2(-.44, 1.65)*softness, compare) + shadowTap(vec2(.33, -1.61)*softness, compare);
    taps += shadowTap(vec2(.98,1.04)*softness, compare) + shadowTap(vec2(-.94,-1.02)*softness, compare);
    return mix(1.0, taps / 8.0, weight);
  }

  void main() {
    float kind = floor(surfaceKind + .5);
    if (photoWildlife > .5 && (kind == 17.0 || kind == 27.0 || kind == 30.0 || kind == 31.0)) discard;
    if (seasonalCut(kind, seasons, originalPosition)) discard;
    float materialKind = kind;
    if (kind == 11.0) materialKind = 4.0;
    else if (kind == 12.0 || kind >= 32.0) materialKind = 5.0;
    else if (kind == 18.0) materialKind = 7.0;
    else if (kind >= 13.0) materialKind = 0.0;
    vec3 n = normalize(surface);
    vec3 sunVector = normalize(sunDirection);
    float treeFilter = sin(world.x * 1.20 + world.z * .77 + .10 * time) * cos(world.z * 1.54 - .13 * time);
    float soilLight = smoothstep(.13, .79, treeFilter);
    vec3 albedo = base;
    float surfaceCoverage = 1.0;
    float leaf = step(4.5, materialKind) * (1.0 - step(6.5, materialKind));
    float photo = max(step(5.5, materialKind), step(31.5,kind)*.72);
    if (materialKind < -1.5) {
      vec2 ground = vec2(world.x * .92 + world.z * .34, world.z * .94 - world.x * .34) * .83;
      vec3 aggregate = sampleGravel(ground);
      float footprint = sin(world.z * 1.7 + sin(world.x * 4.2)) * cos(world.x * 5.0 - world.z * 2.4);
      float roughEdge = sin(world.z * 22.0 + world.x * 12.1) * .055 + footprint * .10;
      float verge = smoothstep(.68, 1.0, abs(atlasUV.x) + roughEdge);
      vec3 groundCover = sampleMaterial(world.xz * 1.16, vec2(0.0, .5));
      albedo = mix(aggregate * (1.05 + .16 * footprint), groundCover * vec3(.68, .79, .58), verge * .88);
      if (seasons.z > .002) {
        float carpet = smoothstep(.24,.66,driftField(world.xz*.57) + abs(atlasUV.x)*.38);
        vec3 leafBed = sampleLeafCarpet(ground*.74);
        albedo = mix(albedo,leafBed*(.93+footprint*.077),seasons.z*(.37+.63*carpet));
      }
      if (depth < 10.0) {
        vec3 luminance = vec3(.25, .62, .13);
        float grain = dot(aggregate, luminance);
        float dx = dot(sampleGravel(ground + vec2(.006, 0.0)), luminance) - grain;
        float dz = dot(sampleGravel(ground + vec2(0.0, .006)), luminance) - grain;
        vec2 bump = vec2(.92 * dx - .34 * dz, .34 * dx + .94 * dz);
        n = normalize(n + vec3(-bump.x, 0.0, -bump.y) * 2.7 * (1.0 - smoothstep(4.0, 10.0, depth)));
      }
    } else if (materialKind > 4.5) {
      vec4 pixel;
      if (materialKind > 8.5) pixel = texture2D(featuresTexture, atlasUV);
      else if (materialKind > 7.5) pixel = texture2D(stopsTexture, atlasUV);
      else if (materialKind > 6.5) pixel = texture2D(naturalTexture, atlasUV);
      else if (materialKind > 5.5) pixel = texture2D(plantsTexture, atlasUV);
      else pixel = texture2D(foliageTexture, botanicUV(atlasUV, kind >= 32.0));
      if (pixel.a < .32) discard;
      surfaceCoverage = smoothstep(.32,.57,pixel.a);
      albedo = pixel.rgb * mix(vec3(.83, .90, .77), vec3(.93, .96, .87), photo);
      if (kind == 8.0 || kind == 9.0) albedo = landmarkWeather(albedo,atlasUV,kind);
      if (!gl_FrontFacing) n = -n;
    } else if (materialKind > .5) {
      vec2 quadrant = vec2(0.0);
      float frequency = .84;
      if (kind > 3.5) { quadrant = vec2(.5, .5); frequency = 1.10; }
      else if (kind > 2.5) { quadrant = vec2(0.0, .5); frequency = 1.04; }
      else if (kind > 1.5) { quadrant = vec2(.5, 0.0); frequency = 1.34; }
      vec3 axis = pow(abs(n), vec3(5.0));
      axis /= max(.001, axis.x + axis.y + axis.z);
      vec3 textureColor = sampleMaterial(world.zy * frequency, quadrant) * axis.x
        + sampleMaterial(world.xz * frequency, quadrant) * axis.y
        + sampleMaterial(world.xy * frequency, quadrant) * axis.z;
      float luminance = dot(textureColor, vec3(.25, .64, .11));
      albedo = mix(base * (.52 + luminance * 1.03), textureColor, kind > 2.5 ? .47 : .40);
      if (kind == 1.0) {
        vec2 barkUV = vec2(world.x*36.0+world.z*28.0, world.y*6.7);
        float crevice = woodlandNoise(barkUV);
        albedo *= .77 + crevice*.33;
        if (depth < 13.0) {
          vec2 groove = vec2(woodlandNoise(barkUV+vec2(.21,0.0)),woodlandNoise(barkUV+vec2(0.0,.17))) - crevice;
          n = normalize(n + vec3(groove.x*n.z,groove.y*.46,-groove.x*n.x)*.30);
        }
        float frost = smoothstep(.79,.98,n.y)*smoothstep(.51,.83,crevice)*seasons.w*.38;
        albedo = mix(albedo, vec3(.70,.77,.81), frost);
      } else if (kind == 2.0 || kind == 4.0) {
        vec2 stoneUV = world.xz*12.4 + world.zy*6.9;
        float grain = woodlandNoise(stoneUV);
        float lichen = smoothstep(.56,.80,woodlandNoise(world.zy*3.5+world.xy*.78));
        albedo *= .85+grain*.28;
        albedo = mix(albedo, mix(vec3(.43,.43,.34),vec3(.51,.54,.35),grain), lichen*.19);
        if (depth < 11.0) {
          vec2 dent = vec2(woodlandNoise(stoneUV+vec2(.24,0.0)),woodlandNoise(stoneUV+vec2(0.0,.25))) - grain;
          n = normalize(n+vec3(-dent.x,0.0,-dent.y)*.32*(1.0-smoothstep(5.0,11.0,depth)));
        }
      }
    }
    if (kind == 11.0 || kind == 12.0 || kind == 5.0 || kind == 6.0) {
      float canopy = .5 + .5 * sin(world.z * .48 + world.x * .67);
      float lightness = dot(albedo, vec3(.24,.64,.12));
      vec3 maple = mix(vec3(.70,.132,.045), vec3(1.0,.69,.15), canopy);
      albedo = mix(albedo, maple * (.32+lightness*.94), seasons.z * .97);
      albedo = mix(albedo, albedo * vec3(.93,1.21,.78), seasons.x*.46 + seasons.y*.33);
    }
    if (kind == 3.0 || kind == 4.0 || kind == 14.0) {
      albedo = mix(albedo, albedo * vec3(.90,1.31,.72), seasons.y*.78);
      if (kind == 3.0 && seasons.z > .002) {
        albedo = mix(albedo,sampleLeafCarpet(world.xz*.68),seasons.z*.60);
      }
    }
    if (kind == 23.0 || kind == 24.0) {
      float fineShade = woodlandNoise(world.xz*42.0+world.zy*37.0);
      albedo *= .91 + fineShade*.18;
    }
    if (kind == 29.0) albedo = mix(albedo, vec3(.36,.29,.18), seasons.w*.76);
    if (kind == 17.0 || kind == 27.0 || kind == 30.0) {
      float coat = woodlandNoise(vec2(originalPosition.x * 143.0 + originalPosition.z*19.0,
        originalPosition.y*44.0 + originalPosition.z*81.0));
      albedo *= .80 + coat*.36;
    }
    if (kind == 26.0 || kind == 28.0) {
      float speckle = woodlandNoise(world.xz*263.0 + world.zy*88.0);
      albedo *= .88 + speckle*.24;
    }
    bool path = kind < -1.5;
    bool rockPhoto = kind == 7.0 && atlasUV.x > .5 && atlasUV.y < .5;
    bool snowMesh = kind == 21.0 || kind == 22.0;
    bool ground = path || kind == 2.0 || kind == 3.0 || kind == 4.0;
    float slush = 0.0;
    float snow = 0.0;
    if (ground || snowMesh || rockPhoto || kind == 8.0) {
      float drift = driftField(world.xz);
      float grain = woodlandNoise(world.xz * 14.0 + world.zy * 4.0);
      float snowCover = clamp(seasons.w * .94 + weather.z * .36, 0.0, 1.0);
      float coverage = smoothstep(.22, .75, drift * .88 + grain * .12);
      if (path) {
        float edge = abs(atlasUV.x) + (drift - .48) * .43;
        snow = snowCover * (.92 * smoothstep(.47, .91, edge) + .16 * coverage * (1.0 - edge));
        slush = snowCover * coverage * (1.0 - smoothstep(.37, .78, edge));
      } else if (ground) {
        float top = kind == 2.0 ? smoothstep(.28, .86, n.y) : smoothstep(.11, .78, abs(n.y));
        snow = snowCover * top * (.30 + coverage * .70);
      } else if (rockPhoto) {
        float faceHeight = 1.0 - fract(atlasUV.y * 2.0);
        snow = snowCover * smoothstep(.34, .81, faceHeight + (coverage - .5) * .27) * .82;
      } else if (kind == 8.0) {
        float footing = fract(atlasUV.y * 2.0);
        snow = snowCover * smoothstep(.67, .92, footing + (coverage - .5) * .16) * .60;
        albedo = mix(albedo, albedo * vec3(1.16, .85, .63), seasons.z * .33 * footing);
      }
      float crystal = woodlandNoise(world.xy * 128.0 + world.zx * 89.0);
      vec3 powder = mix(vec3(.61,.72,.80), vec3(.98,.985,1.0), .49 + grain*.30 + crystal*.18);
      albedo = mix(albedo, powder, snowMesh ? .86 : snow);
      if (snowMesh) {
        float surfaceGrain = (crystal - .5)*.185;
        n = normalize(n + vec3(surfaceGrain,(grain-.5)*.074,-surfaceGrain));
      }
    }
    float facing = max(dot(n, sunVector), 0.0);
    float transmitted = leaf * max(0.0, -dot(n, sunVector)) * .17;
    float shadow = sunlightAt(facing);
    float pathBounce = kind < -1.5 ? .12 : 0.0;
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
    if (snowMesh) {
      float skyGlow = smoothstep(-.37,.87,n.y);
      lit = mix(lit, albedo*(.47+.47*skyGlow),.35);
    }
    if (kind == 26.0) {
      lit += vec3(.84,.64,.46)*pow(max(0.0,dot(n,normalize(eye+sunVector))),19.0)*.17;
    }
    float damp = smoothstep(.26,.76,driftField(world.xz*1.4 + vec2(5.3,-1.8)));
    if (path || kind == 2.0) {
      float sheen = pow(max(dot(n, normalize(eye + sunVector)), 0.0), 22.0);
      float reflection = pow(1.0 - max(dot(n, eye), 0.0), 4.0);
      float wet = clamp(.72 * weather.y + slush, .0, 1.0);
      lit = mix(lit, lit * .58, damp * (.22+wet*.75) * (1.0-snow*.7));
      float grainSheen = path ? .50 + wet * .54 : .81;
      lit += vec3(.93, .88, .66) * (sheen * .42 * shadow + reflection * .12) * damp * grainSheen;
      if (path) {
        vec2 puddle = world.xz * 3.3;
        vec2 cell = floor(puddle);
        float hash = seasonHash(vec3(cell,7.3));
        vec2 impact = vec2(.19 + hash*.60, .18 + seasonHash(vec3(cell,9.4))*.63);
        float phase = fract(time*(1.40+hash) + hash);
        float fromImpact = length(fract(puddle)-impact);
        float rippleFace = 1.0-smoothstep(.010,.025,abs(fromImpact-phase*.30));
        float reflectedSky = reflection*.21 + rippleFace * smoothstep(0.0,.09,phase)*(1.0-phase)*.115;
        lit += vec3(.37,.50,.58)*weather.y*smoothstep(.33,.78,damp)*reflectedSky*(1.0-snow);
      }
    }
    float lantern = exp(-length((world - lanternCenter) * vec3(.88, 1.1, .88)) * 2.8);
    float archLamp = exp(-length(world - (gateCenter + vec3(1.17, -.025, .37))) * 3.8);
    lit += vec3(.65, .26, .052) * (lantern + archLamp * .89) * (.86 + .14 * sin(time * 5.3));
    lit *= mix(vec3(1.0), vec3(.74,.81,.91), weather.x*.55 + seasons.w*.19);
    if (kind == 16.0) lit += base * (.76 + .13 * sin(time * 3.1 + world.y*6.0+world.z));
    if (kind == 25.0) lit += vec3(.98, .92, .75) * pow(max(dot(n, normalize(eye + sunVector)), 0.0), 27.0) * .48;
    if (kind < -.5 && kind > -1.5) lit += vec3(.32, .31, .105) * (.85 + sin(world.y * 14.0 + time * .8) * .15);
    float canopyGap = smoothstep(.08, .26, treeFilter) * (1.0 - smoothstep(.66, 1.0, treeFilter));
    vec3 mist = mix(vec3(.47, .56, .46), vec3(.80, .79, .64),
      .18 + canopyGap * .20 + max(0.0, dot(-eye, sunVector)) * .38);
    mist = mix(mist, vec3(.62,.70,.77), seasons.w*.62+weather.x*.21);
    float fog = 1.0 - exp(-pow(max(depth - 1.8, 0.0) * (.036+weather.w*.067+weather.y*.039), 1.53));
    float lowHaze = (1.0 - smoothstep(.13, 1.7, world.y))
      * smoothstep(2.0, 16.0, depth) * (.12 + .041 * sin(world.x * .62 + world.z * .26));
    vec3 color = mix(lit, mist, clamp(fog + lowHaze, 0.0, 1.0));
    color = mix(color, color * vec3(.91, .99, .95), 1.0 - smoothstep(.14, .65, max(color.r, max(color.g, color.b))));
    float distantCover = surfaceCoverage * (1.0 - smoothstep(32.0, 57.0, depth) * .995);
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
  const { vertices, climbStart, climbEnd, climbSurface, nests, birdStations, hummingbirdFlowers, beeFlowers } = buildGarden();
  const { mesh, ranges } = partitionMesh(vertices);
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
  const climbBase = gl.getUniformLocation(program, "climbStart");
  const climbTop = gl.getUniformLocation(program, "climbEnd");
  const seasonUniform = gl.getUniformLocation(program, "seasons");
  const wildlifeUniform = gl.getUniformLocation(program, "photoWildlife");
  const weatherUniform = gl.getUniformLocation(program, "weather");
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
  let shadowSeason = "";
  let shadowPoint = [0, 0, 0];
  const textures = loadGardenTextures(gl, () => {
    shadowDistance = -Infinity;
    onTextureReady();
  });
  const shadows = createGardenShadows(gl, makeProgram, textures, window.innerWidth < 680);
  const atmosphere = createAtmosphere(gl, makeProgram, entrance);
  const backdrop = createGardenBackdrop(gl, makeProgram, onTextureReady);
  const wildlife = createGardenWildlife(gl, makeProgram, { climbSurface, nests, birdStations, hummingbirdFlowers, beeFlowers }, onTextureReady);
  let quality = 1;
  function paintGeometry(distance, behind, ahead) {
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    for (const { key, first, count } of ranges) {
      if (key * 12 <= distance + ahead && (key + 1) * 12 >= distance - behind) {
        gl.drawArrays(gl.TRIANGLES, first, count);
      }
    }
  }
  return {
    // Performance safeguard: 1 = full resolution, smaller = fewer pixels on slow machines.
    setQuality(value) {
      quality = Math.max(.3, Math.min(1, value));
    },
    render(distance, width, height, { time, zoom, inspection, burst, seasons, weather, aperture = 1, passage = 0 }) {
      const maxDpr = width < 680 ? 1.0 : 1.35;
      const maxPixels = width < 680 ? 900000 : 1800000;
      const resolution = quality * Math.min(window.devicePixelRatio || 1, maxDpr, Math.sqrt(maxPixels / Math.max(1, width * height)));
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
      const seasonKey = seasons.map((value) => Math.round(value * 4)).join("");
      if (shadows && (Math.abs(distance - shadowDistance) > 5.0 || shadowSeason !== seasonKey)) {
        shadowDistance = distance;
        shadowSeason = seasonKey;
        shadowPoint = place(distance + 9, 0, .2);
        shadows.update(shadowPoint, geometry, () => paintGeometry(distance, 18, 33), seasons);
      }
      gl.viewport(0, 0, pixelWidth, pixelHeight);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      backdrop.draw(camera,time,seasons,weather);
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
      gl.uniform3fv(climbBase, climbStart);
      gl.uniform3fv(climbTop, climbEnd);
      gl.uniform4fv(seasonUniform, seasons);
      gl.uniform1f(wildlifeUniform, Number(wildlife.ready));
      gl.uniform4fv(weatherUniform, weather);
      gl.uniform1f(travelWind, distance);
      gl.uniform3fv(sun, sunlight);
      gl.uniform3fv(eyePosition, camera.position);
      gl.uniform3fv(lanternCenter, lanternFlame);
      gl.uniform3fv(shadowCenter, shadowPoint);
      gl.uniform1f(shadowTexel, shadows ? 1 / shadows.size : 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
      paintGeometry(distance, 9, 62);
      gl.disable(gl.BLEND);
      for (const { location } of attributes) gl.disableVertexAttribArray(location);
      wildlife.draw(camera, time, seasons, weather[0]);
      atmosphere.draw(camera, { gate, aperture, time, resolution, focus, burst, seasons, weather });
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
        entrance: project(entranceMarker),
        backdrop: {
          x: Math.max(-9, Math.min(9, Math.atan2(camera.backward[0],camera.backward[2])*20 - camera.position[0]*.62)),
          y: Math.max(-6, Math.min(6, camera.backward[1]*19 - camera.position[1]*1.21)),
          scale: 1.22 + zoom*.13 + .07*(1-Math.exp(-distance*.077))
        }
      };
    }
  };
}
