import { useEffect, useRef, useState } from "react";
import { Application, Graphics, Text, TextStyle } from "pixi.js";
import type { WordCityTile } from "../types";
import { createCityHexGrid, getCityHexPosition } from "../utils/cityHexGrid";

interface CityMapCell {
  x: number;
  y: number;
  tile: WordCityTile | null;
}

interface WordCityMapCanvasProps {
  cells: CityMapCell[];
  width: number;
  height: number;
  minX: number;
  minRow: number;
  myId: number;
  selectedKey: string | null;
  previewKeys: Set<string>;
  detectedKeys: Set<string>;
}

const HEX_W = 112;
const MAP_PAD = 56;

function toColor(hex: string): number {
  return Number.parseInt(hex.replace("#", ""), 16);
}

export const WordCityMapCanvas: React.FC<WordCityMapCanvasProps> = ({
  cells,
  width,
  height,
  minX,
  minRow,
  myId,
  selectedKey,
  previewKeys,
  detectedKeys,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const appRef = useRef<Application | null>(null);
  const pulseRef = useRef<((ticker: { lastTime: number }) => void) | null>(null);
  const [ready, setReady] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let initialized = false;
    const app = new Application();

    void app.init({
      width,
      height,
      autoDensity: true,
      antialias: true,
      backgroundAlpha: 0,
      resolution: Math.min(window.devicePixelRatio || 1, 2, 4096 / Math.max(width, height)),
    }).then(() => {
      initialized = true;
      if (disposed) {
        app.destroy({ removeView: true }, { children: true });
        return;
      }
      app.ticker.stop();
      app.canvas.className = "city-pixi-canvas";
      app.canvas.setAttribute("aria-hidden", "true");
      app.canvas.style.width = `${width}px`;
      app.canvas.style.height = `${height}px`;
      host.appendChild(app.canvas);
      appRef.current = app;
      setRenderError(null);
      setReady(true);
    }).catch((error: unknown) => {
      if (disposed) return;
      console.error("Word City Pixi renderer failed to initialize:", error);
      setRenderError("地圖載入失敗，請重新整理頁面。");
    });

    return () => {
      disposed = true;
      setReady(false);
      appRef.current = null;
      if (initialized) app.destroy({ removeView: true }, { children: true });
    };
  }, [width, height]);

  useEffect(() => {
    const app = appRef.current;
    if (!ready || !app) return;
    if (pulseRef.current) app.ticker.remove(pulseRef.current);
    for (const child of app.stage.removeChildren()) {
      child.destroy({ children: true });
    }

    const grid = createCityHexGrid(cells);
    let selectedGlow: Graphics | null = null;

    for (const cell of cells) {
      const { x, y, tile } = cell;
      const key = `${x},${y}`;
      const position = getCityHexPosition(grid, x, y, minX, minRow, MAP_PAD);
      const owned = Boolean(tile?.owner_id != null && Number(tile.owner_id) === myId);
      const publicLand = Boolean(tile && tile.owner_id == null);
      const detected = detectedKeys.has(key);
      const selected = key === selectedKey;
      const preview = previewKeys.has(key);
      const color = detected
        ? 0xfb7185
        : owned || (tile && !publicLand)
          ? toColor(tile?.color || "#6366f1")
          : publicLand
            ? 0x84cc16
            : 0x94a3b8;
      const alpha = tile ? (publicLand ? 0.48 : 0.76) : 0.19;
      const shape = new Graphics()
        .poly([
          28, 3, 84, 3, 110, 48.5, 84, 94, 28, 94, 2, 48.5,
        ])
        .fill({ color, alpha })
        .stroke({
          color: selected ? 0xf59e0b : preview ? 0x38bdf8 : 0xffffff,
          alpha: selected || preview ? 1 : 0.3,
          width: selected || preview ? 3 : 1,
        });
      shape.position.set(position.left, position.top);
      app.stage.addChild(shape);

      if (selected) {
        selectedGlow = new Graphics()
          .poly([28, 3, 84, 3, 110, 48.5, 84, 94, 28, 94, 2, 48.5])
          .stroke({ color: 0xfbbf24, alpha: 0.9, width: 5 });
        selectedGlow.position.set(position.left, position.top);
        app.stage.addChild(selectedGlow);
      }

      const emoji = detected ? "💣" : tile?.mine_barrier ? "🛡️" : owned ? "🏡" : tile ? "🏰" : "";
      if (emoji) {
        const icon = new Text({
          text: emoji,
          style: new TextStyle({ fontSize: 22, align: "center" }),
        });
        icon.anchor.set(0.5);
        icon.position.set(position.left + HEX_W / 2, position.top + 39);
        app.stage.addChild(icon);
      }

      const label = tile
        ? publicLand ? `公地 ${tile.hp}HP` : `${tile.hp} HP`
        : `${x},${y}`;
      const text = new Text({
        text: label,
        style: new TextStyle({
          fontFamily: "Arial, sans-serif",
          fontSize: 10,
          fontWeight: "bold",
          fill: 0xffffff,
          align: "center",
        }),
      });
      text.anchor.set(0.5);
      text.position.set(position.left + HEX_W / 2, position.top + 68);
      app.stage.addChild(text);

      if (tile) {
        const hp = new Graphics()
          .roundRect(0, 0, 54, 5, 3)
          .fill({ color: 0x0f172a, alpha: 0.45 });
        hp.position.set(position.left + 29, position.top + 55);
        app.stage.addChild(hp);
        const hpFill = new Graphics()
          .roundRect(0, 0, 54 * Math.max(0, Math.min(1, Number(tile.hp) / 4)), 5, 3)
          .fill({ color: 0x10b981 });
        hpFill.position.copyFrom(hp.position);
        app.stage.addChild(hpFill);
      }
    }

    const pulse = (ticker: { lastTime: number }) => {
      if (selectedGlow) {
        selectedGlow.alpha = 0.62 + Math.sin(ticker.lastTime / 180) * 0.3;
      }
    };
    if (selectedGlow && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      pulseRef.current = pulse;
      app.ticker.add(pulse);
      app.ticker.start();
    } else {
      app.ticker.stop();
      app.render();
    }
    return () => {
      app.ticker.remove(pulse);
      app.ticker.stop();
      pulseRef.current = null;
    };
  }, [cells, detectedKeys, height, minRow, minX, myId, previewKeys, ready, selectedKey, width]);

  return (
    <div className="city-pixi-map" ref={hostRef}>
      {renderError && <div className="city-map-render-error" role="alert">{renderError}</div>}
    </div>
  );
};
