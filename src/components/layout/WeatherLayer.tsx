"use client";

import { useEffect, useRef } from "react";
import { useClimate } from "@/contexts/ClimateContext";
import { useTheme } from "@/contexts/ThemeContext";
import type { SeasonName, WeatherName } from "@/lib/weather/climate";

interface Particle {
  // 0=spring petal, 1=summer petal, 2=autumn leaf, 3=rain drop, 4=snow flake
  type: 0 | 1 | 2 | 3 | 4;
  x: number;
  y: number;
  speed: number;
  wind: number;
  tilt: number;
  phase: number;
  size: number;
  colour: number;
}

const pick = (min: number, max: number) => min + Math.random() * (max - min);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const FROST_TILE_SIZE = 256;

function createFrostTile(seedInit: number): HTMLCanvasElement {
  const tile = document.createElement("canvas");
  tile.width = FROST_TILE_SIZE;
  tile.height = FROST_TILE_SIZE;
  const ctx = tile.getContext("2d");
  if (!ctx) return tile;

  let seed = seedInit >>> 0;
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const haze = ctx.createRadialGradient(0, 0, 4, 0, 0, 210);
  haze.addColorStop(0, "#deeff8e0");
  haze.addColorStop(0.3, "#bbd6e2a6");
  haze.addColorStop(0.57, "#bdd5e754");
  haze.addColorStop(1, "#d5eaf400");
  ctx.fillStyle = haze;
  ctx.fillRect(0, 0, FROST_TILE_SIZE, FROST_TILE_SIZE);

  for (let i = 0; i < 900; i++) {
    const angle = (random() * Math.PI) / 2;
    const distance = 180 * random() ** 1.9;
    const x = Math.cos(angle) * distance;
    const y = Math.sin(angle) * distance;
    const grain = (0.35 + random() * 1.4) * (1 - distance / 245);
    ctx.globalAlpha = (1 - distance / 200) * (0.12 + random() * 0.52);
    ctx.fillStyle = i % 5 === 0 ? "#7dabc2" : "#f6fcff";
    ctx.fillRect(x, y, grain, grain * (0.8 + random()));
  }
  ctx.globalAlpha = 1;

  ctx.beginPath();
  const crystal = (x: number, y: number, angle: number, length: number, depth: number) => {
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const tipX = x + dx * length;
    const tipY = y + dy * length;
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + dx * length * 0.62 - dy * 2, y + dy * length * 0.62 + dx * 2, tipX, tipY);
    if (!depth) return;
    const count = depth === 2 ? 4 : 3;
    for (let i = 1; i <= count; i++) {
      const along = 0.2 + (i * 0.64) / count;
      for (const side of [-1, 1]) {
        const spread = angle + side * (0.46 + random() * 0.48);
        crystal(
          x + dx * length * along,
          y + dy * length * along,
          spread,
          length * (1 - along) * (0.37 + random() * 0.38),
          depth - 1
        );
      }
    }
  };

  for (let i = 0; i < 18; i++) {
    const inlet = 8 + random() ** 1.35 * 160;
    const fromTop = i % 2 === 0;
    const angle = fromTop ? 0.85 + random() * 0.64 : 0.12 + random() * 0.63;
    crystal(
      fromTop ? inlet : random() * 5,
      fromTop ? random() * 5 : inlet,
      angle,
      (28 + random() * 110) * (1 - inlet / 250),
      2
    );
  }

  ctx.lineCap = "round";
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = "#78a5ba78";
  ctx.stroke();
  ctx.lineWidth = 1.0;
  ctx.strokeStyle = "#f5fcffc8";
  ctx.stroke();

  const fade = ctx.createRadialGradient(0, 0, 54, 0, 0, 224);
  fade.addColorStop(0, "black");
  fade.addColorStop(0.48, "#000c");
  fade.addColorStop(1, "transparent");
  ctx.globalCompositeOperation = "destination-in";
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, FROST_TILE_SIZE, FROST_TILE_SIZE);
  return tile;
}

function createFogPuff(red: number, green: number, blue: number, seed: number): HTMLCanvasElement {
  const tile = document.createElement("canvas");
  tile.width = 192;
  tile.height = 72;
  const ctx = tile.getContext("2d");
  if (!ctx) return tile;
  const pixels = ctx.createImageData(tile.width, tile.height);
  for (let y = 0; y < tile.height; y++) {
    for (let x = 0; x < tile.width; x++) {
      const a = (x / tile.width) * 2 - 1;
      const b = (y / tile.height) * 2 - 1;
      const edge = Math.max(0, 1 - a * a - b * b);
      const detail =
        0.58 +
        0.17 * Math.sin(a * 9 + Math.sin(b * 12) + seed) +
        0.12 * Math.cos(a * 19 + b * 7 + seed * 5);
      const idx = (y * tile.width + x) * 4;
      pixels.data[idx] = red;
      pixels.data[idx + 1] = green;
      pixels.data[idx + 2] = blue;
      pixels.data[idx + 3] = Math.round(255 * edge ** 1.75 * detail);
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return tile;
}

function intensitiesFor(season: SeasonName, weather: WeatherName): {
  seasonParticles: [number, number, number]; // spring, summer, autumn
  rain: number;
  snow: number;
  fog: number;
  frost: number;
  cloudTint: number;
} {
  const spring = season === "spring" ? 0.65 : 0;
  const summer = season === "summer" ? 0.48 : 0;
  const autumn = season === "autumn" ? 0.9 : 0;
  const frost = season === "winter" ? 0.85 : 0;
  const rain = weather === "rain" ? 1 : 0;
  const snow = weather === "snow" ? 1 : 0;
  const fog = weather === "fog" ? 1 : weather === "rain" ? 0.14 : weather === "snow" ? 0.16 : 0;
  const cloudTint = weather === "clouds" ? 0.55 : weather === "rain" ? 0.6 : 0;
  return {
    seasonParticles: [spring, summer, autumn],
    rain,
    snow,
    fog,
    frost,
    cloudTint,
  };
}

export function WeatherLayer() {
  const { mode, effectiveSeason, effectiveWeather } = useClimate();
  const { dark } = useTheme();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (mode === "off") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frostCorners: HTMLCanvasElement[] | null = null;
    let fogClouds: HTMLCanvasElement[] | null = null;
    const particles: Particle[] = [];
    const credit = [0, 0, 0, 0, 0];

    let width = 0;
    let height = 0;
    let ratio = 1;
    let rafId = 0;
    let lastFrameAt = 0;
    let prevDrawAt = 0;

    const resize = () => {
      const narrow = window.innerWidth <= 600;
      const nextRatio = narrow ? 1 : Math.min(2, window.devicePixelRatio || 1);
      if (window.innerWidth === width && window.innerHeight === height && nextRatio === ratio) return;
      width = window.innerWidth;
      height = window.innerHeight;
      ratio = nextRatio;
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };

    const spawn = (type: 0 | 1 | 2 | 3 | 4) => {
      const speeds = [42, 54, 40, 560, 52];
      const scales = [2.2, 2.5, 3.8, 1, 2.2];
      particles.push({
        type,
        x: pick(-12, width + 12),
        y: -pick(4, 30),
        speed: speeds[type]! * pick(0.65, 1.4),
        wind: pick(-12, 18),
        tilt: pick(0, Math.PI * 2),
        phase: pick(0, Math.PI * 2),
        size: scales[type]! * pick(0.58, 1.42),
        colour: Math.random(),
      });
    };

    const drawParticle = (p: Particle, now: number, strength: number) => {
      ctx.save();
      ctx.globalAlpha = strength * (p.type === 3 ? 0.34 : p.type === 4 ? 0.62 : 0.68);
      ctx.translate(p.x, p.y);
      const t = now / 1000;
      if (p.type === 3) {
        ctx.strokeStyle = dark ? "#9ab8be" : "#789393";
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(-3, -11 - p.size * 6);
        ctx.stroke();
      } else if (p.type === 4) {
        ctx.fillStyle = "#f9fdff";
        ctx.shadowColor = dark ? "#9dc0cc55" : "#64878348";
        ctx.shadowBlur = 2;
        ctx.beginPath();
        ctx.arc(0, 0, p.size, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.rotate(p.tilt + Math.sin(t * 1.45 + p.phase) * 0.85);
        ctx.scale(1, 0.5 + 0.5 * Math.abs(Math.sin(t * 2.6 + p.phase)));
        ctx.fillStyle =
          p.type === 2
            ? p.colour > 0.45
              ? "#aa6634"
              : "#c28f45"
            : p.colour > 0.42
              ? "#d9a3a7"
              : "#dfc2b2";
        const r = p.size;
        ctx.beginPath();
        ctx.moveTo(-r, 0);
        ctx.quadraticCurveTo(0, -r * 0.8, r, 0);
        ctx.quadraticCurveTo(0, r * 0.8, -r, 0);
        ctx.fill();
      }
      ctx.restore();
    };

    const drawFog = (now: number, amount: number, moving: boolean, narrow: boolean) => {
      if (amount < 0.02) return;
      fogClouds ??= [
        createFogPuff(119, 151, 163, 1.8),
        createFogPuff(241, 250, 252, 2.7),
      ];
      const t = moving ? now : 0;
      const fade = ctx.createLinearGradient(0, height * 0.78, 0, height);
      fade.addColorStop(0, "transparent");
      fade.addColorStop(1, dark ? "#69899d" : "#b8cdd6");
      ctx.save();
      ctx.globalAlpha = amount * (narrow ? 0.34 : 0.45);
      ctx.fillStyle = fade;
      ctx.fillRect(0, height * 0.74, width, height * 0.26);

      const puffCount = narrow ? 3 : 5;
      for (let i = 0; i < puffCount; i++) {
        const dir = i % 2 ? 1 : -1;
        const phase = (t * (0.00003 + i * 0.000006) + i * 0.27) % 1;
        const x = (-0.85 + phase * 2.25) * width;
        const y = (0.42 + i * 0.11 + Math.sin(t / 3600 + i * 1.3) * 0.04) * height;
        ctx.globalAlpha = amount * (i === 0 ? 0.18 : 0.32);
        const cloud = fogClouds[dark ? 1 : i % 2]!;
        ctx.drawImage(cloud, dir > 0 ? x : width * 0.25 - x, y, width * (0.62 + (i % 3) * 0.22), height * 0.22);
      }
      ctx.restore();
    };

    const drawFrost = (frostAmount: number, narrow: boolean) => {
      if (frostAmount < 0.02) return;
      frostCorners ??= [7401, 682, 2314, 5028].map(createFrostTile);
      const edge = narrow
        ? Math.min(110, Math.max(54, Math.min(width, height) * 0.22))
        : Math.min(220, Math.max(66, Math.min(width, height) * 0.28));
      ctx.save();
      ctx.globalAlpha = frostAmount * (narrow ? 0.68 : 0.82);
      frostCorners.forEach((tile, idx) => {
        const right = idx % 2 === 1;
        const bottom = idx >= 2;
        ctx.save();
        ctx.translate(right ? width : 0, bottom ? height : 0);
        ctx.scale(right ? -1 : 1, bottom ? -1 : 1);
        ctx.drawImage(tile, 0, 0, edge * (bottom ? 1.05 : 1), edge * (bottom ? 1.02 : 0.85));
        ctx.restore();
      });
      ctx.restore();
    };

    const drawCloudTint = (amount: number) => {
      if (amount < 0.02) return;
      const g = ctx.createLinearGradient(0, 0, 0, height * 0.32);
      g.addColorStop(0, dark ? "rgba(110, 134, 148, 0.14)" : "rgba(130, 152, 162, 0.13)");
      g.addColorStop(1, "transparent");
      ctx.save();
      ctx.globalAlpha = amount;
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, width, height * 0.32);
      ctx.restore();
    };

    const cfg = intensitiesFor(effectiveSeason, effectiveWeather);
    const activeRates: [number, number, number, number, number] = [
      cfg.seasonParticles[0],
      cfg.seasonParticles[1],
      cfg.seasonParticles[2],
      cfg.rain,
      cfg.snow,
    ];

    const draw = (now: number) => {
      rafId = 0;
      if (document.hidden) return;
      resize();

      const narrow = width <= 600;
      const reduced = motionQuery.matches;
      const minFrameMs = narrow ? 42 : 16; // ~24 fps cap on phones

      if (!reduced && lastFrameAt && now - lastFrameAt < minFrameMs) {
        rafId = requestAnimationFrame(draw);
        return;
      }
      lastFrameAt = now;

      const delta = prevDrawAt ? Math.min(0.05, (now - prevDrawAt) / 1000) : 0.016;
      prevDrawAt = now;

      ctx.clearRect(0, 0, width, height);
      drawCloudTint(cfg.cloudTint);
      drawFog(now, cfg.fog, !reduced, narrow);
      drawFrost(cfg.frost, narrow);

      if (reduced) {
        particles.length = 0;
        return;
      }

      const maxParticles = narrow ? 24 : 90;
      const phoneFactor = narrow ? 0.35 : 1;
      const birthrates = [1.8, 1.4, 3.0, 56, 26];
      const widthScale = clamp(width / 900, 0.45, 1.35);

      for (let i = 0; i < 5; i++) {
        const strength = activeRates[i]!;
        if (strength <= 0) continue;
        credit[i] = (credit[i] ?? 0) + delta * birthrates[i]! * strength * widthScale * phoneFactor;
        while (credit[i]! >= 1 && particles.length < maxParticles) {
          spawn(i as 0 | 1 | 2 | 3 | 4);
          credit[i] = credit[i]! - 1;
        }
        if (particles.length >= maxParticles) credit[i] = 0;
      }

      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i]!;
        const wave = p.type === 3 ? 6 : Math.sin(now / 650 + p.phase) * 13;
        p.y += p.speed * delta;
        p.x += (p.wind + wave) * delta;
        const strength = activeRates[p.type]!;
        if (p.y > height + 18 || p.x < -30 || p.x > width + 30 || strength < 0.01) {
          particles.splice(i, 1);
          continue;
        }
        drawParticle(p, now, strength);
      }

      if (!document.hidden) {
        rafId = requestAnimationFrame(draw);
      }
    };

    const wake = () => {
      if (document.hidden) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        prevDrawAt = 0;
        return;
      }
      if (!rafId) rafId = requestAnimationFrame(draw);
    };

    const onResize = () => wake();
    const onVisibility = () => wake();
    const onMotion = () => wake();

    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);
    motionQuery.addEventListener("change", onMotion);
    wake();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
      motionQuery.removeEventListener("change", onMotion);
    };
  }, [mode, effectiveSeason, effectiveWeather, dark]);

  if (mode === "off") return null;

  return (
    <canvas
      id="weather-layer"
      ref={canvasRef}
      className="weather-layer"
      aria-hidden="true"
      data-mode={mode}
      data-season={effectiveSeason}
      data-weather={effectiveWeather}
    />
  );
}
