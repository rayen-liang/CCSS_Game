import { useEffect, useRef, useState } from "react";
import { Application, Container, Graphics, Text, TextStyle } from "pixi.js";
import type { WordCityTile } from "../types";
import { createCityHexGrid, getCityHexPosition } from "../utils/cityHexGrid";

interface CityMapCell {
  x: number;
  y: number;
  tile: WordCityTile | null;
}

interface WordCityMapCanvasProps {
  cells: CityMapCell[];
  minX: number;
  minRow: number;
  myId: number;
  pan: { x: number; y: number };
  zoom: number;
  cameraRef: React.MutableRefObject<CityMapCameraController | null>;
  selectedKey: string | null;
  previewKeys: Set<string>;
  detectedKeys: Set<string>;
  actionAnimation: {
    x: number;
    y: number;
    kind: "expand" | "attack" | "bomb";
    id: number;
  } | null;
}

export interface CityMapCameraController {
  setTransform: (pan: { x: number; y: number }, zoom: number) => void;
}

const HEX_W = 112;
const MAP_PAD = 56;

function toColor(hex: string): number {
  return Number.parseInt(hex.replace("#", ""), 16);
}

export const WordCityMapCanvas: React.FC<WordCityMapCanvasProps> = ({
  cells,
  minX,
  minRow,
  myId,
  pan,
  zoom,
  cameraRef,
  selectedKey,
  previewKeys,
  detectedKeys,
  actionAnimation,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const appRef = useRef<Application | null>(null);
  const worldLayerRef = useRef<Container | null>(null);
  const actionEffectLayerRef = useRef<Container | null>(null);
  const pulseRef = useRef<((ticker: { lastTime: number }) => void) | null>(null);
  const actionAnimatingRef = useRef(false);
  const lastAnimationIdRef = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let initialized = false;
    let resizeObserver: ResizeObserver | null = null;
    const app = new Application();

    void app.init({
      width: Math.max(1, host.clientWidth),
      height: Math.max(1, host.clientHeight),
      autoDensity: true,
      antialias: true,
      backgroundAlpha: 0,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
    }).then(() => {
      initialized = true;
      if (disposed) {
        app.destroy({ removeView: true }, { children: true });
        return;
      }
      app.ticker.stop();
      app.canvas.className = "city-pixi-canvas";
      app.canvas.setAttribute("aria-hidden", "true");
      host.appendChild(app.canvas);
      const worldLayer = new Container();
      const actionEffectLayer = new Container();
      app.stage.addChild(worldLayer);
      app.stage.addChild(actionEffectLayer);
      worldLayerRef.current = worldLayer;
      actionEffectLayerRef.current = actionEffectLayer;
      cameraRef.current = {
        setTransform: (nextPan, nextZoom) => {
          worldLayer.position.set(nextPan.x, nextPan.y);
          worldLayer.scale.set(nextZoom);
          actionEffectLayer.position.set(nextPan.x, nextPan.y);
          actionEffectLayer.scale.set(nextZoom);
          app.render();
        },
      };
      const resizeRenderer = () => {
        const nextWidth = host.clientWidth;
        const nextHeight = host.clientHeight;
        if (nextWidth > 0 && nextHeight > 0) {
          app.renderer.resize(nextWidth, nextHeight);
          app.render();
        }
      };
      resizeObserver = new ResizeObserver(resizeRenderer);
      resizeObserver.observe(host);
      resizeRenderer();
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
      resizeObserver?.disconnect();
      cameraRef.current = null;
      worldLayerRef.current = null;
      actionEffectLayerRef.current = null;
      if (initialized) app.destroy({ removeView: true }, { children: true });
    };
  }, [cameraRef]);

  useEffect(() => {
    if (ready) cameraRef.current?.setTransform(pan, zoom);
  }, [cameraRef, pan, ready, zoom]);

  useEffect(() => {
    const app = appRef.current;
    const actionEffectLayer = actionEffectLayerRef.current;
    if (!ready || !app || !actionEffectLayer || !actionAnimation) return;
    if (lastAnimationIdRef.current === actionAnimation.id) return;
    lastAnimationIdRef.current = actionAnimation.id;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    actionAnimatingRef.current = true;

    const grid = createCityHexGrid([{ x: actionAnimation.x, y: actionAnimation.y }]);
    const position = getCityHexPosition(grid, actionAnimation.x, actionAnimation.y, minX, minRow, MAP_PAD);
    const centerX = position.left + HEX_W / 2;
    const centerY = position.top + 49;
    const color =
      actionAnimation.kind === "expand"
        ? 0x34d399
        : actionAnimation.kind === "bomb"
          ? 0xf97316
          : 0xfb7185;
    const burst = new Graphics();
    actionEffectLayer.addChild(burst);
    let elapsed = 0;
    const animate = (ticker: { deltaMS: number }) => {
      elapsed += ticker.deltaMS;
      const progress = Math.min(1, elapsed / 620);
      const ease = 1 - (1 - progress) ** 3;
      burst.clear();
      burst
        .circle(centerX, centerY, 14 + ease * 74)
        .stroke({ color, alpha: 1 - progress, width: 5 * (1 - progress) + 1 });
      for (let index = 0; index < 8; index += 1) {
        const angle = (Math.PI * 2 * index) / 8;
        const distance = 12 + ease * (38 + (index % 3) * 8);
        burst
          .circle(
            centerX + Math.cos(angle) * distance,
            centerY + Math.sin(angle) * distance,
            Math.max(1, 4 * (1 - progress))
          )
          .fill({ color, alpha: 1 - progress });
      }
      app.render();
      if (progress >= 1) {
        app.ticker.remove(animate);
        actionEffectLayer.removeChild(burst);
        burst.destroy();
        actionAnimatingRef.current = false;
        if (!pulseRef.current) app.ticker.stop();
      }
    };
    app.ticker.add(animate);
    app.ticker.start();
    return () => {
      app.ticker.remove(animate);
      actionEffectLayer.removeChild(burst);
      burst.destroy();
      actionAnimatingRef.current = false;
      if (!pulseRef.current) app.ticker.stop();
    };
  }, [actionAnimation, minRow, minX, ready]);

  useEffect(() => {
    const app = appRef.current;
    const worldLayer = worldLayerRef.current;
    if (!ready || !app || !worldLayer) return;
    if (pulseRef.current) app.ticker.remove(pulseRef.current);
    for (const child of worldLayer.removeChildren()) {
      child.destroy({ children: true });
    }
    worldLayer.position.set(pan.x, pan.y);
    worldLayer.scale.set(zoom);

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
      worldLayer.addChild(shape);

      if (selected) {
        selectedGlow = new Graphics()
          .poly([28, 3, 84, 3, 110, 48.5, 84, 94, 28, 94, 2, 48.5])
          .stroke({ color: 0xfbbf24, alpha: 0.9, width: 5 });
        selectedGlow.position.set(position.left, position.top);
        worldLayer.addChild(selectedGlow);
      }

      const emoji = detected ? "💣" : tile?.mine_barrier ? "🛡️" : owned ? "🏡" : tile ? "🏰" : "";
      if (emoji) {
        const icon = new Text({
          text: emoji,
          style: new TextStyle({ fontSize: 22, align: "center" }),
        });
        icon.anchor.set(0.5);
        icon.position.set(position.left + HEX_W / 2, position.top + 39);
        worldLayer.addChild(icon);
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
      worldLayer.addChild(text);

      if (tile) {
        const hp = new Graphics()
          .roundRect(0, 0, 54, 5, 3)
          .fill({ color: 0x0f172a, alpha: 0.45 });
        hp.position.set(position.left + 29, position.top + 55);
        worldLayer.addChild(hp);
        const hpFill = new Graphics()
          .roundRect(0, 0, 54 * Math.max(0, Math.min(1, Number(tile.hp) / 4)), 5, 3)
          .fill({ color: 0x10b981 });
        hpFill.position.copyFrom(hp.position);
        worldLayer.addChild(hpFill);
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
      pulseRef.current = null;
      if (!actionAnimatingRef.current) app.ticker.stop();
    };
  }, [cells, detectedKeys, minRow, minX, myId, previewKeys, ready, selectedKey]);

  return (
    <div className="city-pixi-map" ref={hostRef}>
      {renderError && <div className="city-map-render-error" role="alert">{renderError}</div>}
    </div>
  );
};
