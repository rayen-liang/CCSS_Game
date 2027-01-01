import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import confetti from "canvas-confetti";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookMarked,
  BookOpen,
  Bomb,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Crosshair,
  LocateFixed,
  Map as MapIcon,
  Maximize2,
  Minimize2,
  Palette,
  Radar,
  RefreshCw,
  ShieldAlert,
  Shuffle,
  Siren,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { apiRequest, buildMainSsoRelinkUrl, uid } from "../api";
import type { GameBootstrapData, GameUser, WordCityTile } from "../types";
import { playSfx } from "../utils/arcadeFx";
import { LevelAvatar } from "../utils/ccssLevel";
import { QuestionSourcePicker } from "./QuestionSourcePicker";
import { SentenceBuilderWidget } from "./SentenceBuilderWidget";
import { BouncingLogo } from "./BouncingLogo";

interface WordCityArenaProps {
  user: GameUser;
  data: GameBootstrapData;
  onSyncNeeded: () => Promise<void> | void;
}

type CityActionMode = "expand" | "bomb" | "attack" | "teleport";

interface HexPoint {
  tile: WordCityTile | null;
  x: number;
  y: number;
  row: number;
}

const HEX_W = 112;
const HEX_H = 100;
const STEP_X = 84;
const STEP_Y = 98;
const MAP_PAD = 56;
const CITY_ATTACK_RANGE = 4;
const HEX_NEIGHBORS: Array<[number, number]> = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

interface CityActionTier {
  id: "small" | "large";
  label: string;
  cost: number;
  radius: number;
  power: number;
  summary: string;
}

const CITY_TIERS: Record<"expand" | "bomb", CityActionTier[]> = {
  expand: [
    {
      id: "small",
      label: "1 圈擴張（6格）",
      cost: 10,
      radius: 1,
      power: 1,
      summary: "10 遊戲幣 · 占領空地 3 HP / 敵地扣 1 HP",
    },
    {
      id: "large",
      label: "2 圈大擴張（18格）",
      cost: 25,
      radius: 2,
      power: 2,
      summary: "25 遊戲幣 · 占領空地 3 HP / 敵地扣 2 HP",
    },
  ],
  bomb: [
    {
      id: "small",
      label: "小爆彈（1圈）",
      cost: 15,
      radius: 1,
      power: 2,
      summary: "15 遊戲幣 · 傷敵 2 HP / 補己 +2 HP",
    },
    {
      id: "large",
      label: "大爆彈（2圈）",
      cost: 30,
      radius: 2,
      power: 3,
      summary: "30 遊戲幣 · 傷敵 3 HP / 補己 +3 HP",
    },
  ],
};

function getSelectedCityTier(mode: CityActionMode, coins: number): CityActionTier {
  if (mode === "bomb") {
    return coins >= 30 ? CITY_TIERS.bomb[1] : CITY_TIERS.bomb[0];
  }
  return coins >= 25 ? CITY_TIERS.expand[1] : CITY_TIERS.expand[0];
}

function hexDistance(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dx + dy));
}

export const WordCityArena: React.FC<WordCityArenaProps> = ({
  user,
  data,
  onSyncNeeded,
}) => {
  const city = data.city;
  const [isFullscreenPlay, setIsFullscreenPlay] = useState<boolean>(true);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState<boolean>(false);
  const [showRulesModal, setShowRulesModal] = useState<boolean>(false);
  const [showColorPopover, setShowColorPopover] = useState<boolean>(false);
  const [showMinePrefPopover, setShowMinePrefPopover] = useState<boolean>(false);
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);

  const [mode, setMode] = useState<CityActionMode>("expand");
  const [coins, setCoins] = useState<number>(10);
  const [selectedPos, setSelectedPos] = useState<{ x: number; y: number } | null>(
    null
  );
  const [bombOrigin, setBombOrigin] = useState<string>("");
  const [colorValue, setColorValue] = useState<string>(
    city.player?.color || "#6366f1"
  );

  // One-question-at-a-time mine defusal state
  const [challengeAnswers, setChallengeAnswers] = useState<Record<string, string>>(
    {}
  );
  const [activeMineQIdx, setActiveMineQIdx] = useState<number>(0);
  const [challengeFontScale, setChallengeFontScale] = useState<"sm" | "md" | "lg">(
    "md"
  );

  const [detectedMines, setDetectedMines] = useState<{
    mines: Array<[number, number]>;
    expiresAt: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    tone: "success" | "error" | "info";
  } | null>(null);
  const [recentActionFx, setRecentActionFx] = useState<{
    keys: Set<string>;
    kind: "expand" | "bomb" | "attack" | "teleport";
  } | null>(null);

  const fullscreenShellRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const alertedChallengeIdRef = useRef<number | null>(null);
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    originOffsetX: number;
    originOffsetY: number;
    rafId: number | null;
  }>({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    originOffsetX: 0,
    originOffsetY: 0,
    rafId: null,
  });
  const suppressNextTileClickRef = useRef(false);
  const [zoom, setZoom] = useState<number>(0.78);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const zoomRef = useRef<number>(0.78);
  const panRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const initializedViewRef = useRef(false);
  const pointerMapRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ distance: number; zoom: number } | null>(null);

  const myId = Number(user.id);
  const ownedTiles = useMemo(
    () => (city.tiles || []).filter((t) => t.owner_id != null && Number(t.owner_id) === myId),
    [city.tiles, myId]
  );

  const detectorItem = useMemo(
    () =>
      (data.purchases || []).find(
        (p) => p.product_key === "word_city_detector" && p.status === "inventory"
      ) || null,
    [data.purchases]
  );

  const activeChallenge = city.mine_challenges?.[0] || null;
  const totalChallengeQuestions = activeChallenge?.questions.length ?? 0;
  const answeredChallengeCount = useMemo(() => {
    if (!activeChallenge) return 0;
    return activeChallenge.questions.filter((q) =>
      Boolean(challengeAnswers[String(q.id)])
    ).length;
  }, [activeChallenge, challengeAnswers]);
  const currentMineQuestion =
    activeChallenge?.questions[
      Math.min(Math.max(0, activeMineQIdx), Math.max(0, totalChallengeQuestions - 1))
    ] || null;

  useEffect(() => {
    if (!recentActionFx) return;
    const timer = window.setTimeout(() => setRecentActionFx(null), 1400);
    return () => window.clearTimeout(timer);
  }, [recentActionFx]);

  // Dramatic entrance sound when mine challenge triggers
  useEffect(() => {
    if (!activeChallenge) {
      alertedChallengeIdRef.current = null;
      setActiveMineQIdx(0);
      return;
    }
    if (alertedChallengeIdRef.current !== activeChallenge.id) {
      alertedChallengeIdRef.current = activeChallenge.id;
      setActiveMineQIdx(0);
      playSfx("mineAlarm");
      if (
        typeof navigator !== "undefined" &&
        typeof navigator.vibrate === "function" &&
        (navigator as unknown as { userActivation?: { hasBeenActive?: boolean } })
          .userActivation?.hasBeenActive
      ) {
        navigator.vibrate([120, 60, 160, 60, 220]);
      }
    }
  }, [activeChallenge?.id]);

  // Keyboard shortcuts during Mine Defusal (1-4 / A-D select, Left/Right navigate, Enter submit)
  useEffect(() => {
    if (!activeChallenge || !currentMineQuestion || busy) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const key = e.key.toLowerCase();
      if (currentMineQuestion.question_type !== "sentence_reorder") {
        const opts = currentMineQuestion.options || [];
        let optIdx = -1;
        if (key >= "1" && key <= "4") optIdx = Number(key) - 1;
        else if (key === "a") optIdx = 0;
        else if (key === "b") optIdx = 1;
        else if (key === "c") optIdx = 2;
        else if (key === "d") optIdx = 3;
        if (optIdx >= 0 && opts[optIdx]) {
          e.preventDefault();
          playSfx("select");
          setChallengeAnswers((prev) => ({
            ...prev,
            [String(currentMineQuestion.id)]: opts[optIdx],
          }));
          return;
        }
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        setActiveMineQIdx((i) => Math.min(totalChallengeQuestions - 1, i + 1));
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setActiveMineQIdx((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeChallenge, currentMineQuestion, busy, totalChallengeQuestions]);

  // Listen for browser Fullscreen changes
  useEffect(() => {
    const onFsChange = () => {
      setIsNativeFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    setColorValue(city.player?.color || "#6366f1");
  }, [city.player?.color]);

  useEffect(() => {
    if (ownedTiles.length > 0 && !bombOrigin) {
      setBombOrigin(`${ownedTiles[0].x},${ownedTiles[0].y}`);
    }
  }, [ownedTiles, bombOrigin]);

  // Smart auto-pick closest owned tile in bomb_range when user clicks a target in bomb mode
  useEffect(() => {
    if (mode !== "bomb" || !selectedPos || ownedTiles.length === 0) return;
    let bestTile = ownedTiles[0];
    let bestDist = hexDistance(bestTile.x, bestTile.y, selectedPos.x, selectedPos.y);
    for (const t of ownedTiles) {
      const d = hexDistance(t.x, t.y, selectedPos.x, selectedPos.y);
      if (d < bestDist) {
        bestDist = d;
        bestTile = t;
      }
    }
    setBombOrigin(`${bestTile.x},${bestTile.y}`);
  }, [mode, selectedPos, ownedTiles]);

  useEffect(() => {
    if (!detectedMines) return;
    const msLeft = detectedMines.expiresAt - Date.now();
    if (msLeft <= 0) {
      setDetectedMines(null);
      return;
    }
    const timer = window.setTimeout(() => setDetectedMines(null), msLeft);
    return () => window.clearTimeout(timer);
  }, [detectedMines]);

  // Build map geometry, territories, and non-overlapping cluster labels
  const mapModel = useMemo(() => {
    const tiles = city.tiles || [];
    const coords: HexPoint[] = tiles.map((tile) => ({
      tile,
      x: Number(tile.x),
      y: Number(tile.y),
      row: Number(tile.y) + Number(tile.x) / 2,
    }));
    const occupied = new Set(coords.map((p) => `${p.x},${p.y}`));
    const landCells: HexPoint[] = [...coords];
    const landKeys = new Set(occupied);
    // Keep nearby unclaimed cells compact (radius 3, max ~320 tiles) so 2-ring expand targets stay clickable without DOM bloat
    const viewRadius = 3;

    for (const point of coords.filter((p) => p.tile?.owner_id != null && Number(p.tile.owner_id) === myId)) {
      for (let dx = -viewRadius; dx <= viewRadius && landCells.length < 320; dx += 1) {
        for (let dy = -viewRadius; dy <= viewRadius && landCells.length < 320; dy += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dx + dy)) > viewRadius) {
            continue;
          }
          const x = point.x + dx;
          const y = point.y + dy;
          const key = `${x},${y}`;
          if (landKeys.has(key)) continue;
          landKeys.add(key);
          landCells.push({ tile: null, x, y, row: y + x / 2 });
        }
      }
    }

    const minX = Math.min(...landCells.map((p) => p.x), 0);
    const maxX = Math.max(...landCells.map((p) => p.x), 0);
    const minRow = Math.min(...landCells.map((p) => p.row), 0);
    const maxRow = Math.max(...landCells.map((p) => p.row), 0);
    const width = MAP_PAD * 2 + (maxX - minX) * STEP_X + HEX_W;
    const height = MAP_PAD * 2 + (maxRow - minRow) * STEP_Y + HEX_H;

    const focusPoints = coords.filter((p) => p.tile?.owner_id != null && Number(p.tile.owner_id) === myId);
    const targets = focusPoints.length ? focusPoints : coords;
    const focusX = targets.length
      ? targets.reduce(
          (sum, p) => sum + MAP_PAD + (p.x - minX) * STEP_X + HEX_W / 2,
          0
        ) / targets.length
      : width / 2;
    const focusY = targets.length
      ? targets.reduce(
          (sum, p) => sum + MAP_PAD + (p.row - minRow) * STEP_Y + HEX_H / 2,
          0
        ) / targets.length
      : height / 2;

    const ownedMap = new Map<string, HexPoint>();
    for (const p of coords) {
      if (p.tile && p.tile.owner_id != null) {
        ownedMap.set(`${p.x},${p.y}`, p);
      }
    }
    const visited = new Set<string>();
    const territories: HexPoint[][] = [];
    for (const p of ownedMap.values()) {
      const startKey = `${p.x},${p.y}`;
      if (visited.has(startKey) || !p.tile) continue;
      const ownerId = Number(p.tile.owner_id);
      const queue: HexPoint[] = [p];
      const group: HexPoint[] = [];
      visited.add(startKey);
      for (let i = 0; i < queue.length; i += 1) {
        const cur = queue[i];
        group.push(cur);
        for (const [dx, dy] of HEX_NEIGHBORS) {
          const nk = `${cur.x + dx},${cur.y + dy}`;
          const nb = ownedMap.get(nk);
          if (!nb || nb.tile?.owner_id == null || Number(nb.tile.owner_id) !== ownerId || visited.has(nk)) continue;
          visited.add(nk);
          queue.push(nb);
        }
      }
      territories.push(group);
    }

    const placedBoxes: Array<{
      left: number;
      right: number;
      top: number;
      bottom: number;
    }> = [];
    const offsets: Array<[number, number]> = [
      [0, 0],
      [0, -24],
      [0, 24],
      [-34, 0],
      [34, 0],
      [0, -46],
      [0, 46],
      [-48, -22],
      [48, -22],
      [-48, 22],
      [48, 22],
    ];
    const territoryLabels = territories
      .sort((a, b) => b.length - a.length)
      .map((group, idx) => {
        const name = group[0].tile?.display_name || "玩家";
        const boxW = Math.min(170, Math.max(74, Array.from(name).length * 12 + 26));
        const cx =
          group.reduce(
            (s, t) => s + MAP_PAD + (t.x - minX) * STEP_X + HEX_W / 2,
            0
          ) / group.length;
        const cy =
          group.reduce(
            (s, t) => s + MAP_PAD + (t.row - minRow) * STEP_Y + HEX_H / 2,
            0
          ) / group.length;
        let chosen: { x: number; y: number } | null = null;
        for (const [ox, oy] of offsets) {
          const x = cx + ox;
          const y = cy + oy;
          const b = { left: x - boxW / 2, right: x + boxW / 2, top: y - 13, bottom: y + 13 };
          if (
            placedBoxes.every(
              (o) =>
                b.right + 8 <= o.left ||
                b.left - 8 >= o.right ||
                b.bottom + 5 <= o.top ||
                b.top - 5 >= o.bottom
            )
          ) {
            chosen = { x, y };
            placedBoxes.push(b);
            break;
          }
        }
        if (!chosen) chosen = { x: cx, y: cy };
        return {
          key: `lbl-${idx}-${group[0].x}-${group[0].y}`,
          x: chosen.x,
          y: chosen.y,
          name,
          count: group.length,
          color: group[0].tile?.color || "#83b887",
        };
      });

    const tileLookup = new Map<string, WordCityTile>();
    for (const t of tiles) {
      tileLookup.set(`${t.x},${t.y}`, t);
    }

    return {
      landCells,
      minX,
      minRow,
      width,
      height,
      focusX,
      focusY,
      territoryLabels,
      tileLookup,
    };
  }, [city.tiles, myId]);

  const applyTransformNow = (nextPan: { x: number; y: number }, nextZoom: number) => {
    panRef.current = nextPan;
    zoomRef.current = nextZoom;
    if (worldRef.current) {
      worldRef.current.style.transform = `translate3d(${nextPan.x}px, ${nextPan.y}px, 0) scale(${nextZoom})`;
    }
  };

  const resetCamera = (targetZoom = 0.78) => {
    const vp = viewportRef.current;
    const vw = vp?.clientWidth || window.innerWidth || 800;
    const vh = vp?.clientHeight || (isFullscreenPlay ? window.innerHeight * 0.62 : 440);
    const mobileZoom = window.matchMedia("(max-width: 720px)").matches
      ? Math.min(targetZoom, 0.58)
      : targetZoom;
    const nextPan = {
      x: vw / 2 - mapModel.focusX * mobileZoom,
      y: vh / 2 - mapModel.focusY * mobileZoom,
    };
    applyTransformNow(nextPan, mobileZoom);
    setZoom(mobileZoom);
    setPan(nextPan);
  };

  useEffect(() => {
    if (!initializedViewRef.current) {
      initializedViewRef.current = true;
      window.setTimeout(() => resetCamera(0.78), 30);
    }
  }, [mapModel.focusX, mapModel.focusY]);

  useEffect(() => {
    if (isFullscreenPlay) {
      window.setTimeout(() => resetCamera(zoomRef.current), 40);
    }
  }, [isFullscreenPlay]);

  const applyZoom = (factor: number) => {
    const curZoom = zoomRef.current;
    const curPan = panRef.current;
    const nextZoom = Math.min(1.65, Math.max(0.35, Number((curZoom * factor).toFixed(2))));
    const vp = viewportRef.current;
    const vw = vp?.clientWidth || 680;
    const vh = vp?.clientHeight || 420;
    const worldCx = (vw / 2 - curPan.x) / curZoom;
    const worldCy = (vh / 2 - curPan.y) / curZoom;
    const nextPan = {
      x: vw / 2 - worldCx * nextZoom,
      y: vh / 2 - worldCy * nextZoom,
    };
    applyTransformNow(nextPan, nextZoom);
    setZoom(nextZoom);
    setPan(nextPan);
  };

  const toggleBrowserFullscreen = async () => {
    try {
      if (!document.fullscreenElement && fullscreenShellRef.current) {
        await fullscreenShellRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore if browser blocks Fullscreen API.
    }
  };

  const selectedTileInfo = useMemo(() => {
    if (!selectedPos) return null;
    const tile = mapModel.tileLookup.get(`${selectedPos.x},${selectedPos.y}`) || null;
    return {
      x: selectedPos.x,
      y: selectedPos.y,
      tile,
      isOwned: tile?.owner_id != null && Number(tile.owner_id) === myId,
      isPublic: Boolean(tile && tile.owner_id == null),
      isEnemy: Boolean(tile && tile.owner_id != null && Number(tile.owner_id) !== myId),
      isEmpty: !tile,
    };
  }, [selectedPos, mapModel.tileLookup, myId]);

  const activeTier = useMemo(() => getSelectedCityTier(mode, coins), [mode, coins]);
  const lastSpawnSigRef = useRef<string>("");

  useEffect(() => {
    const spawned = city.spawned_tiles;
    if (!spawned || spawned.length === 0) return;
    const sig = spawned.map(([x, y]) => `${x},${y}`).join("|");
    if (lastSpawnSigRef.current === sig) return;
    lastSpawnSigRef.current = sig;
    const coordsText = spawned.map(([x, y]) => `(${x}, ${y})`).join("、");
    setFeedback({
      text: `🌱 你原本沒有領地，系統已於空地隨機建立 3 格初始領地：${coordsText}（每格 3 HP）！`,
      tone: "success",
    });
    window.setTimeout(() => resetCamera(0.84), 60);
  }, [city.spawned_tiles]);

  const actionSummary = useMemo(() => {
    const balance = data.wallet_balance;
    const bombRange = Math.max(Number(city.settings?.bomb_range || 4), 8);
    const teleportCost = Number(city.settings?.teleport_cost || 15);

    if (!city.settings?.enabled) {
      return { valid: false, previewKeys: new Set<string>(), message: "Word City 目前由管理員暫停中。" };
    }
    if (activeChallenge) {
      return { valid: false, previewKeys: new Set<string>(), message: "⚠️ 警報尚未解除！請完成拆彈任務！" };
    }

    if (mode === "teleport") {
      const count = Math.floor(ownedTiles.length / 2);
      const valid = count > 0 && teleportCost > 0 && balance >= teleportCost;
      return {
        valid,
        previewKeys: new Set<string>(),
        message:
          count < 1
            ? "至少需要擁有 2 格領地才能使用策略搬家。"
            : balance < teleportCost
            ? `遊戲幣不足（需 ${teleportCost} 遊戲幣）。`
            : `花費 ${teleportCost} 遊戲幣：隨機搬家 ${count} 格領地到新空地並保留原 HP。`,
      };
    }

    if (!selectedPos) {
      return {
        valid: false,
        previewKeys: new Set<string>(),
        message:
          mode === "expand"
            ? "請點選地圖上「你的領地 (🏡)」作為擴張中心。"
            : mode === "bomb"
            ? "請點選地圖任一目標（自動由最近領地發射）。"
            : "請點選地圖上的公有地或敵方領地進行精準突襲。",
      };
    }

    const targetTile = mapModel.tileLookup.get(`${selectedPos.x},${selectedPos.y}`);

    if (mode === "attack") {
      const inRange = ownedTiles.some(
        (tile) => hexDistance(tile.x, tile.y, selectedPos.x, selectedPos.y) <= CITY_ATTACK_RANGE
      );
      const valid = Boolean(targetTile) &&
        (targetTile!.owner_id == null || Number(targetTile!.owner_id) !== myId) &&
        inRange &&
        balance >= 5;
      return {
        valid,
        previewKeys: valid ? new Set([`${selectedPos.x},${selectedPos.y}`]) : new Set<string>(),
        message: !targetTile
          ? "單格突襲只能打已存在的公有地或敵方領地。"
          : targetTile.owner_id != null && Number(targetTile.owner_id) === myId
          ? "不能攻擊自己的領地！"
          : !inRange
          ? `突襲目標須在己方領地 ${CITY_ATTACK_RANGE} 格內。`
          : balance < 5
          ? "遊戲幣不足（單格突襲固定 5 遊戲幣）。"
          : `固定 5 遊戲幣：對 (${selectedPos.x}, ${selectedPos.y}) 固定造成 2 HP 傷害；歸零立即占領為 3 HP！`,
      };
    }

    if (activeTier.cost > balance) {
      return {
        valid: false,
        previewKeys: new Set<string>(),
        message: `遊戲幣不足（此方案需 ${activeTier.cost} 遊戲幣，目前餘額 ${balance}）。`,
      };
    }

    if (mode === "expand" && (!targetTile || targetTile.owner_id == null || Number(targetTile.owner_id) !== myId)) {
      return {
        valid: false,
        previewKeys: new Set<string>(),
        message: "擴張中心必須是「你自己的領地 (🏡)」喔！",
      };
    }

    if (mode === "bomb") {
      const [ox, oy] = bombOrigin.split(",").map(Number);
      const originTile = mapModel.tileLookup.get(`${ox},${oy}`);
      if (!originTile || originTile.owner_id == null || Number(originTile.owner_id) !== myId) {
        return { valid: false, previewKeys: new Set<string>(), message: "找不到可用的己方領地進行發射。" };
      }
      if (hexDistance(ox, oy, selectedPos.x, selectedPos.y) > bombRange) {
        return {
          valid: false,
          previewKeys: new Set<string>(),
          message: `目標距離過遠（最大射程 ${bombRange} 格）。`,
        };
      }
    }

    const radius = activeTier.radius;
    const previewKeys = new Set<string>();
    let openCount = 0;
    let publicCount = 0;
    let enemyCount = 0;
    let ownCount = 0;
    for (let tx = selectedPos.x - radius; tx <= selectedPos.x + radius; tx += 1) {
      for (let ty = selectedPos.y - radius; ty <= selectedPos.y + radius; ty += 1) {
        if (hexDistance(tx, ty, selectedPos.x, selectedPos.y) > radius) continue;
        if (mode === "expand" && tx === selectedPos.x && ty === selectedPos.y) continue;
        if (Math.abs(tx) > 100 || Math.abs(ty) > 100) continue;
        const key = `${tx},${ty}`;
        const t = mapModel.tileLookup.get(key);
        if (!t) {
          if (mode === "expand") {
            openCount += 1;
            previewKeys.add(key);
          }
        } else if (t.owner_id == null) {
          publicCount += 1;
          previewKeys.add(key);
        } else if (Number(t.owner_id) === myId) {
          ownCount += 1;
          if (mode === "bomb") previewKeys.add(key);
        } else {
          enemyCount += 1;
          previewKeys.add(key);
        }
      }
    }

    const desc =
      mode === "expand"
        ? `${activeTier.label}（${activeTier.cost} 遊戲幣）：占領 ${openCount} 空地 + ${publicCount} 公有地，對 ${enemyCount} 敵地造成 ${activeTier.power} HP 傷害`
        : `${activeTier.label}（${activeTier.cost} 遊戲幣）：對 ${publicCount + enemyCount} 非己方地造成 ${activeTier.power} HP 傷害，治療 ${ownCount} 己方領地 +${activeTier.power} HP`;

    return { valid: true, previewKeys, message: desc };
  }, [
    city.settings,
    data.wallet_balance,
    activeChallenge,
    mode,
    ownedTiles.length,
    selectedPos,
    mapModel.tileLookup,
    myId,
    activeTier,
    bombOrigin,
    ownedTiles,
  ]);

  const handleActionSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!actionSummary.valid) return;
    if ("vibrate" in navigator) navigator.vibrate(20);
    setBusy(true);
    setFeedback(null);
    try {
      const payload: Record<string, any> = {
        mode,
        request_id: uid("city"),
      };
      const actionKeys = new Set(actionSummary.previewKeys);
      if (mode === "expand" || mode === "bomb") {
        payload.coins = activeTier.cost;
      }
      if (mode !== "teleport" && selectedPos) {
        payload.x = selectedPos.x;
        payload.y = selectedPos.y;
      }
      if (mode === "bomb" && bombOrigin) {
        const [ox, oy] = bombOrigin.split(",").map(Number);
        payload.origin_x = ox;
        payload.origin_y = oy;
      }
      const res = await apiRequest<{
        coins_spent: number;
        multiplier?: number;
        affected?: number;
        damage?: number;
        respawned_tiles?: Array<[number, number]>;
        moved?: Array<{ to: [number, number] }>;
        mine_challenges?: any[];
      }>("/api/word-city/actions", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (mode === "teleport" && res.moved?.length) {
        for (const move of res.moved) actionKeys.add(`${move.to[0]},${move.to[1]}`);
      }
      setRecentActionFx({ keys: actionKeys, kind: mode });

      const respawnNote = res.respawned_tiles?.length
        ? `（同時為你隨機重建 ${res.respawned_tiles.length} 格初始領地！）`
        : "";
      const outcome =
        mode === "teleport" && res.moved?.length
          ? `策略搬家完成，已將 ${res.moved.length} 格領地遷往新空地！`
          : mode === "attack"
          ? `精準突襲造成 ${res.damage ?? 2} HP 傷害！`
          : `${activeTier.label} 完成，共影響 ${res.affected ?? 0} 格領地。`;
      const hitMine = Boolean(res.mine_challenges?.length);
      setFeedback({
        text: `${outcome}${respawnNote} 已扣除 ${res.coins_spent} 遊戲幣。${
          hitMine ? " 🚨 踩到隱藏地雷！進入緊急拆彈模式！" : ""
        }`,
        tone: hitMine ? "error" : "success",
      });
      if (!hitMine) {
        playSfx("success");
        confetti({ particleCount: 55, spread: 60, origin: { y: 0.65 } });
      }
      setSelectedPos(null);
      await onSyncNeeded();
      if (res.respawned_tiles?.length || mode === "teleport") {
        window.setTimeout(() => resetCamera(0.84), 80);
      }
    } catch (err: any) {
      setFeedback({
        text: err?.message || "Word City 行動失敗",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDetector = async () => {
    if (!detectorItem || !selectedPos) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ mines?: Array<[number, number]> }>(
        "/api/word-city/detector",
        {
          method: "POST",
          body: JSON.stringify({
            purchase_id: detectorItem.id,
            x: selectedPos.x,
            y: selectedPos.y,
          }),
        }
      );
      const mines = res.mines || [];
      setDetectedMines({ mines, expiresAt: Date.now() + 5000 });
      playSfx(mines.length ? "urgentTick" : "select");
      setFeedback({
        text: mines.length
          ? `🔎 探測到 ${mines.length} 顆隱藏地雷（亮起 5 秒）：${mines
              .map(([mx, my]) => `(${mx}, ${my})`)
              .join("、")}`
          : "🔎 周圍非常安全，未偵測到地雷！",
        tone: "info",
      });
      await onSyncNeeded();
    } catch (err: any) {
      setFeedback({ text: err?.message || "探測器使用失敗", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const handleChallengeSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeChallenge) return;
    if (answeredChallengeCount < totalChallengeQuestions) {
      // Jump directly to first unanswered question
      const missingIdx = activeChallenge.questions.findIndex(
        (q) => !challengeAnswers[String(q.id)]
      );
      if (missingIdx >= 0) setActiveMineQIdx(missingIdx);
      setFeedback({
        text: `請先完成第 ${missingIdx + 1} 題再送出拆彈！`,
        tone: "error",
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ correct_count: number; bonus_coins?: number }>(
        `/api/word-city/challenges/${activeChallenge.id}`,
        {
          method: "POST",
          body: JSON.stringify({ responses: challengeAnswers }),
        }
      );
      setChallengeAnswers({});
      setActiveMineQIdx(0);
      const defused = res.correct_count === 3;
      const bonusText = res.bonus_coins ? `，額外獲得 +${res.bonus_coins} 遊戲幣獎勵！` : "！";
      setFeedback({
        text: defused
          ? `🎉 3/3 全部答對，地雷已成功拆除${bonusText}紅色警報解除！`
          : `💥 僅答對 ${res.correct_count}/3 題，地雷引爆並形成 10 HP 公有結界區！`,
        tone: defused ? "success" : "error",
      });
      if (defused) {
        playSfx("success");
        confetti({ particleCount: 95, spread: 80, origin: { y: 0.6 } });
      } else {
        playSfx("boom");
      }
      await onSyncNeeded();
    } catch (err: any) {
      setFeedback({ text: err?.message || "提交拆彈答案失敗", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const handleColorSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await apiRequest("/api/word-city/color", {
        method: "POST",
        body: JSON.stringify({ color: colorValue }),
      });
      setFeedback({ text: "領地專屬顏色已更新！", tone: "success" });
      setShowColorPopover(false);
      await onSyncNeeded();
    } catch (err: any) {
      setFeedback({ text: err?.message || "更新顏色失敗", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  // Memoize rendered hex tiles so panning/UI modal toggles never re-diff hundreds of tile nodes
  const renderedHexNodes = useMemo(() => {
    const detectedSet = detectedMines
      ? new Set(detectedMines.mines.map(([mx, my]) => `${mx},${my}`))
      : null;

    return mapModel.landCells.map(({ tile, x, y, row }) => {
      const key = `${x},${y}`;
      const isSelected = selectedPos?.x === x && selectedPos?.y === y;
      const isPreview = actionSummary.previewKeys.has(key);
      const isDetected = detectedSet ? detectedSet.has(key) : false;
      const hasActionFx = recentActionFx?.keys.has(key) ?? false;
      const isOwned = Boolean(tile && tile.owner_id != null && Number(tile.owner_id) === myId);
      const isPublic = Boolean(tile && tile.owner_id == null);
      const isUnclaimed = !tile;
      const showGraphic = isOwned || isDetected || Boolean(tile?.mine_barrier) || Boolean(tile && tile.owner_id != null);
      const hpPct = tile ? Math.max(0, Math.min(100, Number(tile.hp) * 25)) : 0;

      return (
        <button
          key={key}
          type="button"
          className={[
            "hex-tile",
            isOwned ? "is-owned" : "",
            isPublic ? "is-public" : "",
            isUnclaimed ? "is-unclaimed" : "",
            tile?.mine_barrier ? "is-barrier" : "",
            isSelected ? "is-selected" : "",
            isPreview ? "is-preview" : "",
            isDetected ? "is-detected" : "",
            hasActionFx ? `is-action-${recentActionFx?.kind}` : "",
          ]
            .filter(Boolean)
            .join(" ")}
          style={
            {
              left: MAP_PAD + (x - mapModel.minX) * STEP_X,
              top: MAP_PAD + (row - mapModel.minRow) * STEP_Y,
              "--tile-color": tile?.color || "#9db68c",
              "--hp": `${hpPct}%`,
            } as React.CSSProperties
          }
          onClick={() => {
            if (suppressNextTileClickRef.current) {
              suppressNextTileClickRef.current = false;
              return;
            }
            playSfx("select");
            if ("vibrate" in navigator) navigator.vibrate(8);
            setSelectedPos({ x, y });
          }}
          draggable={false}
          title={`${
            isUnclaimed
              ? "可擴張空地"
              : isPublic
              ? "公有土地"
              : `${tile?.display_name || "玩家"}的領地`
          } (${x}, ${y})`}
        >
          {showGraphic ? (
            <>
              <span className="hex-emoji">
                {isDetected
                  ? "💣"
                  : tile?.mine_barrier
                  ? "🛡️"
                  : isOwned
                  ? "🏡"
                  : "🏰"}
              </span>
              {tile && (
                <span className="hex-hp-track">
                  <i />
                </span>
              )}
              <small>{tile ? `${tile.hp} HP` : `${x},${y}`}</small>
            </>
          ) : isPublic && tile ? (
            <small className="hex-plain-label">公地 {tile.hp}HP</small>
          ) : (
            <small className="hex-plain-label">{x},{y}</small>
          )}
        </button>
      );
    });
  }, [mapModel.landCells, mapModel.minX, mapModel.minRow, selectedPos, actionSummary.previewKeys, detectedMines, myId, recentActionFx]);

  const commitDragPan = () => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    if (dragRef.current.rafId !== null) {
      window.cancelAnimationFrame(dragRef.current.rafId);
      dragRef.current.rafId = null;
    }
    setPan({ ...panRef.current });
  };

  const pointerDistance = (points: Array<{ x: number; y: number }>) =>
    points.length >= 2
      ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y)
      : 0;

  const finishPointer = (pointerId: number) => {
    const suppressClick = dragRef.current.moved;
    pointerMapRef.current.delete(pointerId);
    if (pointerMapRef.current.size < 2) pinchRef.current = null;
    commitDragPan();
    viewportRef.current?.classList.remove("is-panning");
    dragRef.current.moved = false;
    if (suppressClick) {
      suppressNextTileClickRef.current = true;
      window.setTimeout(() => {
        suppressNextTileClickRef.current = false;
      }, 0);
    }
  };

  const draggableHexViewport = (
    <div
      ref={viewportRef}
      className={`city-viewport ${isFullscreenPlay ? "is-fs-viewport" : ""}`}
      onDragStart={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        pointerMapRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try {
          const hitTile =
            e.target instanceof Element
              ? e.target.closest<HTMLElement>(".hex-tile")
              : null;
          (hitTile ?? e.currentTarget).setPointerCapture(e.pointerId);
        } catch {
          // Pointer capture is optional on older mobile browsers.
        }
        e.currentTarget.classList.add("is-panning");
        if (pointerMapRef.current.size === 2) {
          const points = Array.from(pointerMapRef.current.values());
          pinchRef.current = {
            distance: pointerDistance(points),
            zoom: zoomRef.current,
          };
          dragRef.current.active = false;
          dragRef.current.moved = true;
          return;
        }
        dragRef.current = {
          active: true,
          moved: false,
          startX: e.clientX,
          startY: e.clientY,
          originOffsetX: panRef.current.x,
          originOffsetY: panRef.current.y,
          rafId: null,
        };
      }}
      onPointerMove={(e) => {
        if (!pointerMapRef.current.has(e.pointerId)) return;
        pointerMapRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointerMapRef.current.size >= 2 && pinchRef.current) {
          const points = Array.from(pointerMapRef.current.values()).slice(0, 2);
          const distance = pointerDistance(points);
          if (distance > 0 && pinchRef.current.distance > 0) {
            const nextZoom = Math.min(
              1.65,
              Math.max(0.35, pinchRef.current.zoom * (distance / pinchRef.current.distance))
            );
            zoomRef.current = nextZoom;
            setZoom(nextZoom);
            if (worldRef.current) {
              worldRef.current.style.transform = `translate3d(${panRef.current.x}px, ${panRef.current.y}px, 0) scale(${nextZoom})`;
            }
          }
          return;
        }
        if (!dragRef.current.active) return;
        const dx = e.clientX - dragRef.current.startX;
        const dy = e.clientY - dragRef.current.startY;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
          dragRef.current.moved = true;
          e.preventDefault();
        }
        const nextPan = {
          x: dragRef.current.originOffsetX + dx,
          y: dragRef.current.originOffsetY + dy,
        };
        panRef.current = nextPan;
        if (dragRef.current.rafId === null) {
          dragRef.current.rafId = window.requestAnimationFrame(() => {
            dragRef.current.rafId = null;
            if (worldRef.current) {
              worldRef.current.style.transform = `translate3d(${panRef.current.x}px, ${panRef.current.y}px, 0) scale(${zoomRef.current})`;
            }
          });
        }
      }}
      onPointerUp={(e) => {
        finishPointer(e.pointerId);
      }}
      onPointerLeave={(e) => {
        finishPointer(e.pointerId);
      }}
      onPointerCancel={(e) => {
        finishPointer(e.pointerId);
      }}
      onWheel={(e) => {
        e.preventDefault();
        applyZoom(e.deltaY < 0 ? 1.1 : 0.9);
      }}
    >
      <div
        ref={worldRef}
        className="city-world"
        style={{
          width: mapModel.width,
          height: mapModel.height,
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
        }}
      >
        {mapModel.territoryLabels.map((lbl) => (
          <span
            key={lbl.key}
            className="territory-nameplate"
            style={
              {
                left: lbl.x,
                top: lbl.y,
                "--label-color": lbl.color,
              } as React.CSSProperties
            }
          >
            <strong>{lbl.name}</strong>
            {lbl.count > 1 && <small>{lbl.count}格</small>}
          </span>
        ))}

        {renderedHexNodes}
      </div>

      {/* Floating Map Zoom & Camera Toolbar inside canvas */}
      <div className="map-floating-controls">
        <button
          type="button"
          className="btn btn-icon"
          onClick={() => applyZoom(0.84)}
          aria-label="縮小地圖"
        >
          <ZoomOut size={16} />
        </button>
        <span className="zoom-readout">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="btn btn-icon"
          onClick={() => applyZoom(1.18)}
          aria-label="放大地圖"
        >
          <ZoomIn size={16} />
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => resetCamera(0.78)}
        >
          <LocateFixed size={14} />
          回我領地
        </button>
      </div>

      <div className="map-drag-hint" aria-hidden="true">
        拖曳移動 · 點擊選地
      </div>

      {/* Floating Legend inside bottom-left of map */}
      <div className="map-floating-legend">
        <span>
          <i className="dot-owned" />
          我的領地
        </span>
        <span>
          <i className="dot-open" />
          空地
        </span>
        <span>
          <i className="dot-selected" />
          已選
        </span>
        <span>
          <i className="dot-preview" />
          範圍預覽
        </span>
      </div>
    </div>
  );

  const commandActionForm = (
    <form className="city-fs-command-form" onSubmit={handleActionSubmit}>
      {selectedTileInfo && (
        <div className="selected-tile-inspector">
          <div>
            <strong>
              已鎖定 ({selectedTileInfo.x}, {selectedTileInfo.y}) ·{" "}
              {selectedTileInfo.isOwned
                ? "你的領地"
                : selectedTileInfo.isPublic
                ? "公有土地"
                : selectedTileInfo.isEnemy
                ? `${selectedTileInfo.tile?.display_name || "對手"}的領地`
                : "未開拓空地"}
            </strong>
            {selectedTileInfo.tile && (
              <span className="hp-chip">{selectedTileInfo.tile.hp} HP</span>
            )}
          </div>
          <div className="inspector-quick-modes">
            {selectedTileInfo.isOwned && mode !== "expand" && (
              <button
                type="button"
                className="chip-btn active"
                onClick={() => setMode("expand")}
              >
                設為擴張中心
              </button>
            )}
            {(selectedTileInfo.isEnemy || selectedTileInfo.isPublic) &&
              mode === "expand" && (
                <>
                  <button
                    type="button"
                    className="chip-btn active"
                    onClick={() => setMode("attack")}
                  >
                    切換單格突襲
                  </button>
                  <button
                    type="button"
                    className="chip-btn"
                    onClick={() => setMode("bomb")}
                  >
                    切換投擲爆彈
                  </button>
                </>
              )}
          </div>
        </div>
      )}

      <div className="city-dock-controls-row">
        <div className="action-mode-pills">
          {(
            [
              ["expand", "擴張領地", <Sparkles size={15} key="ex" />],
              ["bomb", "攻城爆彈", <Bomb size={15} key="bm" />],
              ["attack", "精準突襲", <Crosshair size={15} key="at" />],
              ["teleport", "策略搬家", <Shuffle size={15} key="tp" />],
            ] as Array<[CityActionMode, string, React.ReactNode]>
          ).map(([key, label, icon]) => (
            <button
              key={key}
              type="button"
              className={`mode-chip-btn ${mode === key ? "active" : ""}`}
              onClick={() => {
                playSfx("select");
                setMode(key);
                if (key === "expand") setCoins(CITY_TIERS.expand[0].cost);
                else if (key === "bomb") setCoins(CITY_TIERS.bomb[0].cost);
              }}
            >
              {icon}
              <span>{label}</span>
            </button>
          ))}
        </div>

        {detectorItem && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!selectedPos || busy}
            onClick={handleDetector}
          >
            <Radar size={15} />
            地雷探測 (5秒)
          </button>
        )}
      </div>

      {(mode === "expand" || mode === "bomb") && (
        <div className="city-dock-params-row">
          <div className="city-tier-grid" role="radiogroup" aria-label="選擇行動方案">
            {CITY_TIERS[mode].map((tier) => {
              const selected = activeTier.id === tier.id;
              return (
                <button
                  key={tier.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`city-tier-chip ${selected ? "is-selected" : ""}`}
                  onClick={() => {
                    playSfx("select");
                    setCoins(tier.cost);
                  }}
                >
                  <strong>{tier.label}</strong>
                  <span>{tier.summary}</span>
                </button>
              );
            })}
          </div>
          {mode === "bomb" && bombOrigin && (
            <span className="bomb-auto-origin-pill">
              🎯 自動從領地 ({bombOrigin}) 發射
            </span>
          )}
        </div>
      )}

      <div className="city-dock-submit-row">
        <div
          className={`action-preview-box ${
            actionSummary.valid ? "is-ready" : "is-warn"
          }`}
        >
          {actionSummary.message}
        </div>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={!actionSummary.valid || busy}
        >
          {busy ? "執行中..." : "確認執行行動"}
        </button>
      </div>
    </form>
  );

  // Portaled single-question emergency mine defusal overlay (renders on top of everything, zero text clipping!)
  const mineEmergencyPortal =
    activeChallenge &&
    typeof document !== "undefined" &&
    createPortal(
      <>
        <div className="mine-screen-strobe" aria-hidden="true" />
        <div className="mine-hazard-ticker" role="alert">
          <Siren size={18} className="siren-spin" />
          <span>
            ⚠️ DANGER · MINE TRIGGERED · 踩中地雷警報！請逐題完成 3 題拆彈任務！
          </span>
          <Siren size={18} className="siren-spin" />
        </div>

        <div
          className="mine-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mine-defuse-heading"
        >
          <form
            className="mine-challenge-card mine-challenge-card--alarm mine-modal-panel"
            onSubmit={handleChallengeSubmit}
          >
            <div className="mine-hazard-stripe" aria-hidden="true" />

            <div className="mine-alarm-header">
              <div className="mine-alarm-title-group">
                <div className="mine-siren-badge">
                  <AlertTriangle size={24} />
                </div>
                <div>
                  <span className="mine-eyebrow">
                    EMERGENCY DEFUSAL PROTOCOL · 第 {activeMineQIdx + 1} /{" "}
                    {totalChallengeQuestions} 題
                  </span>
                  <h2 id="mine-defuse-heading">💣 緊急警報！踩到隱藏地雷！</h2>
                  <p>
                    地雷座標：
                    {activeChallenge.mine_positions
                      .map(([mx, my]) => `(${mx}, ${my})`)
                      .join("、")}{" "}
                    · 3 題全對立領 +15 遊戲幣！
                  </p>
                </div>
              </div>

              <div className="mine-header-controls">
                <div className="font-size-pills" aria-label="拆彈題目字級">
                  {(["sm", "md", "lg"] as const).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      className={`chip-btn ${challengeFontScale === sz ? "active" : ""}`}
                      onClick={() => setChallengeFontScale(sz)}
                    >
                      {sz === "sm" ? "小" : sz === "md" ? "中" : "大"}
                    </button>
                  ))}
                </div>
                <span
                  className={`mine-progress-pill ${
                    answeredChallengeCount === totalChallengeQuestions
                      ? "is-complete"
                      : ""
                  }`}
                >
                  已完成 {answeredChallengeCount} / {totalChallengeQuestions}
                </span>
              </div>
            </div>

            {/* Question Step Switcher Tabs */}
            <div className="mine-step-tabs" role="tablist" aria-label="拆彈題目切換">
              {activeChallenge.questions.map((q, idx) => {
                const answered = Boolean(challengeAnswers[String(q.id)]);
                const current = idx === activeMineQIdx;
                return (
                  <button
                    key={q.id}
                    type="button"
                    role="tab"
                    aria-selected={current}
                    className={`mine-step-tab ${current ? "is-current" : ""} ${
                      answered ? "is-answered" : ""
                    }`}
                    onClick={() => setActiveMineQIdx(idx)}
                  >
                    <span className={`q-status-dot ${answered ? "is-done" : "is-alert"}`}>
                      {answered ? "✓" : idx + 1}
                    </span>
                    <span>第 {idx + 1} 題</span>
                  </button>
                );
              })}
            </div>

            {/* Single Focused Question Card (NO <legend> protrusion bug!) */}
            {currentMineQuestion && (
              <div
                key={`mine-q-${activeMineQIdx}`}
                className={`mine-single-question scale-${challengeFontScale}`}
              >
                <div className="mine-prompt-box">
                  <span className="mine-q-tag">第 {activeMineQIdx + 1} 題</span>
                  <p className="mine-prompt-text">{currentMineQuestion.prompt}</p>
                </div>

                {currentMineQuestion.question_type === "sentence_reorder" ? (
                  <SentenceBuilderWidget
                    tokens={currentMineQuestion.options || []}
                    value={challengeAnswers[String(currentMineQuestion.id)] || ""}
                    onChange={(nextSentence) =>
                      setChallengeAnswers((prev) => ({
                        ...prev,
                        [String(currentMineQuestion.id)]: nextSentence,
                      }))
                    }
                    disabled={busy}
                    variant="mine"
                  />
                ) : (
                  <div className="mine-options-grid">
                    {currentMineQuestion.options.map((opt, optIdx) => {
                      const picked =
                        challengeAnswers[String(currentMineQuestion.id)] === opt;
                      return (
                        <button
                          key={opt}
                          type="button"
                          className={`mine-option-btn ${picked ? "is-selected" : ""}`}
                          style={{ "--opt-i": optIdx } as React.CSSProperties}
                          onClick={() => {
                            playSfx("select");
                            setChallengeAnswers((prev) => ({
                              ...prev,
                              [String(currentMineQuestion.id)]: opt,
                            }));
                          }}
                        >
                          <span className="mine-opt-keycap">
                            {String.fromCharCode(65 + optIdx)}
                          </span>
                          <span className="mine-opt-label">{opt}</span>
                          {picked && (
                            <span className="mine-opt-picked-pill">
                              <CheckCircle2 size={15} />
                              已選
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="mine-submit-bar">
              <div className="mine-nav-btns">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={activeMineQIdx === 0}
                  onClick={() => setActiveMineQIdx((i) => Math.max(0, i - 1))}
                >
                  <ArrowLeft size={15} />
                  上一題
                </button>
                {activeMineQIdx < totalChallengeQuestions - 1 && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      setActiveMineQIdx((i) =>
                        Math.min(totalChallengeQuestions - 1, i + 1)
                      )
                    }
                  >
                    下一題
                    <ArrowRight size={15} />
                  </button>
                )}
              </div>

              <button
                type="submit"
                className={`btn ${
                  answeredChallengeCount === totalChallengeQuestions
                    ? "btn-defuse-ready"
                    : "btn-danger-pulse"
                }`}
                disabled={busy || answeredChallengeCount < totalChallengeQuestions}
              >
                <ShieldAlert size={17} />
                {busy
                  ? "拆彈驗證中..."
                  : answeredChallengeCount === totalChallengeQuestions
                  ? `確認提交拆彈 (${answeredChallengeCount}/${totalChallengeQuestions})`
                  : `請完成所有題目 (${answeredChallengeCount}/${totalChallengeQuestions})`}
              </button>
            </div>
          </form>
        </div>
      </>,
      document.body
    );

  // Fullscreen Standalone Draggable Word City Canvas Mode
  if (isFullscreenPlay && typeof document !== "undefined") {
    return (
      <>
        {mineEmergencyPortal}
        {createPortal(
          <div
            ref={fullscreenShellRef}
            className="city-fullscreen-shell"
            role="region"
            aria-label="Word City 全螢幕領土地圖"
          >
            <header className="city-fs-topbar">
              <div className="city-fs-left">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    if (document.fullscreenElement) {
                      void document.exitFullscreen().catch(() => {});
                    }
                    setIsFullscreenPlay(false);
                  }}
                >
                  <ArrowLeft size={15} />
                  <span>返回大廳 / 切換遊戲</span>
                </button>
                <strong className="city-fs-brand">
                  <BouncingLogo size="sm" title="CCSS Word City" />
                  <span>Word City 領土戰</span>
                </strong>
              </div>

              <div className="city-fs-stats">
                <span className="fs-stat-chip fs-stat-avatar" title="與 CCSS 本站同步解鎖頭像">
                  <LevelAvatar score={data.system_score ?? 0} size="xs" />
                  <strong>{user.display_name || user.username}</strong>
                </span>
                <span className="fs-stat-chip">
                  🪙 遊戲幣 <strong>{data.wallet_balance}</strong>
                </span>
                <span className="fs-stat-chip">
                  🏡 我的領地 <strong>{ownedTiles.length}</strong>
                </span>
              </div>

              <div className="city-fs-tools">
                <a
                  href={buildMainSsoRelinkUrl("city")}
                  className="btn btn-icon"
                  title="重新從 CCSS 主站同步登入身分"
                  aria-label="重新從 CCSS 主站同步登入身分"
                >
                  <ShieldAlert size={16} />
                </a>
                <button
                  type="button"
                  className="btn btn-icon"
                  onClick={() => {
                    setShowMinePrefPopover((v) => !v);
                    setShowColorPopover(false);
                  }}
                  title="設定地雷題庫出處"
                  aria-label="設定地雷題庫出處"
                >
                  <BookMarked size={16} />
                </button>
                <button
                  type="button"
                  className="btn btn-icon"
                  onClick={() => {
                    setShowColorPopover((v) => !v);
                    setShowMinePrefPopover(false);
                  }}
                  title="領地代表色"
                >
                  <Palette size={16} />
                </button>
                <button
                  type="button"
                  className="btn btn-icon"
                  onClick={() => setShowRulesModal(true)}
                  title="查看規則"
                >
                  <BookOpen size={16} />
                </button>
                <button
                  type="button"
                  className="btn btn-icon"
                  onClick={() => void toggleBrowserFullscreen()}
                  title={isNativeFullscreen ? "退出瀏覽器全螢幕" : "切換瀏覽器全螢幕"}
                >
                  {isNativeFullscreen ? (
                    <Minimize2 size={16} />
                  ) : (
                    <Maximize2 size={16} />
                  )}
                </button>
                <button
                  type="button"
                  className="btn btn-icon"
                  onClick={() => void onSyncNeeded()}
                  title="刷新地圖"
                >
                  <RefreshCw size={16} />
                </button>
              </div>
            </header>

            {showMinePrefPopover && (
              <div className="city-fs-popover city-fs-mine-popover glass-panel">
                <QuestionSourcePicker
                  target="mine"
                  title="💣 地雷挑戰出題範圍設定"
                  description="自訂踩到地雷時抽取的題庫與複習單元（不選則隨機從全部題庫抽題）"
                  banks={data.question_banks || []}
                  pref={data.mine_question_pref}
                  onSaved={onSyncNeeded}
                  compact
                />
              </div>
            )}

            {showColorPopover && (
              <form className="city-fs-popover glass-panel" onSubmit={handleColorSave}>
                <label className="color-input-label">
                  <span>領地旗幟顏色</span>
                  <input
                    type="color"
                    value={colorValue}
                    onChange={(e) => setColorValue(e.target.value)}
                  />
                </label>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                  套用
                </button>
              </form>
            )}

            <div className="city-fs-map-stage">
              {feedback && (
                <div className="city-fs-toast">
                  <div className={`alert-banner alert-${feedback.tone}`} role="status">
                    {feedback.text}
                  </div>
                </div>
              )}
              {draggableHexViewport}
            </div>

            <div className={`city-fs-dock glass-panel ${dockCollapsed ? "is-collapsed" : ""}`}>
              <button
                type="button"
                className="dock-collapse-toggle"
                onClick={() => setDockCollapsed((c) => !c)}
              >
                <Compass size={15} />
                <span>{dockCollapsed ? "展開行動控制列" : "收合行動控制列（最大化地圖）"}</span>
                {dockCollapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>
              {!dockCollapsed && commandActionForm}
            </div>

            {showRulesModal && (
              <div
                className="city-rules-backdrop"
                onClick={() => setShowRulesModal(false)}
              >
                <div
                  className="city-rules-modal glass-panel"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="board-header">
                    <h2>📖 Word City 簡明遊戲規則</h2>
                    <button
                      type="button"
                      className="btn btn-icon"
                      onClick={() => setShowRulesModal(false)}
                    >
                      <X size={16} />
                    </button>
                  </div>
                  <ul className="rules-compact-list">
                    <li>
                      <strong>🌱 隨機空地出生：</strong>玩家沒有土地時，系統會自動在一處無主空地隨機建立 <strong>3 格相連初始領地（每格 3 HP）</strong>。
                    </li>
                    <li>
                      <strong>✨ 擴張領地：</strong>點自己領地為中心，選 <code>1 圈（10 幣）</code> 或 <code>2 圈（25 幣）</code>，直接占領空地/公有地為 3 HP，並打擊圈內敵地。
                    </li>
                    <li>
                      <strong>💣 攻城爆彈：</strong>點地圖目標即可（系統自動配對最近領地發射），<code>小爆彈（15 幣）</code>傷敵 / 補己各 2 HP；<code>大爆彈（30 幣）</code>各 3 HP。
                    </li>
                    <li>
                      <strong>🎯 精準突襲 & 🔀 搬家：</strong>突襲固定 <code>5 幣</code>、造成 <strong>2 HP 傷害</strong>，且限己方領地 <strong>{CITY_ATTACK_RANGE} 格內</strong>；領地 ≥ 2 格可花 <code>{city.settings?.teleport_cost || 15} 幣</code> 隨機搬遷一半領地。
                    </li>
                    <li>
                      <strong>🚨 地雷拆彈大獎：</strong>開拓空地有 30% 機率觸發 3 題拆彈挑戰：全對 <strong>直接贈送 +15 遊戲幣</strong>；失手則轉化為可攻破的 10 HP 結界。
                    </li>
                  </ul>
                </div>
              </div>
            )}
          </div>,
          document.body
        )}
      </>
    );
  }

  // Overview Mode (shown when user clicks "返回大廳 / 切換遊戲" from Fullscreen Canvas)
  return (
    <section className="game-section page-enter">
      {mineEmergencyPortal}

      <div className="section-hero hero-city glass-panel">
        <div className="hero-copy">
          <h1>🏙️ Word City 領土爭奪戰</h1>
          <p>擴張領土、拆除地雷 · 遊戲幣與宮格共用，不扣主站積分。</p>
          <div className="city-overview-actions">
            <button
              type="button"
              className="btn btn-primary btn-ready-pulse"
              onClick={() => setIsFullscreenPlay(true)}
            >
              <Maximize2 size={17} />
              進入地圖
            </button>
          </div>
        </div>

        <div className="hero-metrics-grid">
          <div className="metric-box">
            <span>共用遊戲積分</span>
            <strong>{data.wallet_balance}</strong>
          </div>
          <div className="metric-box">
            <span>我的領地格數</span>
            <strong>{ownedTiles.length}</strong>
          </div>
          <div className="metric-box">
            <span>初始出生規則</span>
            <strong>隨機 3 格 (3 HP)</strong>
          </div>
          <div className="metric-box">
            <span>系統狀態</span>
            <strong>{city.settings?.enabled ? "開放對戰" : "維護暫停"}</strong>
          </div>
        </div>
      </div>

      {feedback && (
        <div className={`alert-banner alert-${feedback.tone}`} role="status">
          {feedback.text}
        </div>
      )}

      <div className="lobby-two-col">
        <div className="glass-panel lobby-card">
          <div className="card-heading">
            <MapIcon size={20} />
            <div>
              <h2>領地操作說明</h2>
              <p>進入全螢幕模式後可自由拖曳縮放整片六角地圖</p>
            </div>
          </div>
          <ul className="rules-compact-list">
            <li>
              <strong>🌱 隨機出生：</strong>目前無土地時，系統會於空地隨機建立 3 格相連初始領地（每格 3 HP）。
            </li>
            <li>
              <strong>✨ 擴張領地：</strong>選自己土地為中心，<code>1 圈（10 幣）</code> / <code>2 圈（25 幣）</code> 占領空地並打擊敵方。
            </li>
            <li>
              <strong>💣 攻城爆彈：</strong>點目標自動就近發射，<code>15 幣 ±2 HP</code> / <code>30 幣 ±3 HP</code>（敵方受傷、己方補血）。
            </li>
            <li>
              <strong>🎯 精準突襲 & 🔀 搬家：</strong>突襲固定 <code>5 幣 / 2 HP</code>，限己方領地 <strong>{CITY_ATTACK_RANGE} 格內</strong>；花 <code>{city.settings?.teleport_cost || 15} 幣</code> 隨機搬遷一半領地。踩雷 3 題全對獲 <strong>+15 遊戲幣</strong>！
            </li>
          </ul>
        </div>

        <div className="glass-panel lobby-card">
          <div className="card-heading">
            <Palette size={20} />
            <div>
              <h2>領地旗幟顏色設定</h2>
              <p>自訂地圖上屬於你的領地顏色</p>
            </div>
          </div>
          <form className="color-picker-row" onSubmit={handleColorSave}>
            <label className="color-input-label">
              <span>我的領地代表色</span>
              <input
                type="color"
                value={colorValue}
                onChange={(e) => setColorValue(e.target.value)}
              />
            </label>
            <button type="submit" className="btn btn-secondary" disabled={busy}>
              儲存領地顏色
            </button>
          </form>
        </div>

        <div className="glass-panel lobby-card lobby-full-span">
          <QuestionSourcePicker
            target="mine"
            title="💣 地雷題庫出處與複習範圍設定"
            description="設定探索 Word City 踩中地雷時，拆彈題目要抽取哪一個題庫與單元範圍！"
            banks={data.question_banks || []}
            pref={data.mine_question_pref}
            onSaved={onSyncNeeded}
          />
        </div>
      </div>
    </section>
  );
};
