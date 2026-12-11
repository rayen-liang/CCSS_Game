import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import confetti from "canvas-confetti";
import {
  AlertTriangle,
  Bomb,
  CheckCircle2,
  Compass,
  Crosshair,
  LocateFixed,
  Map as MapIcon,
  Palette,
  Radar,
  RefreshCw,
  ShieldAlert,
  Shuffle,
  Siren,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { apiRequest, uid } from "../api";
import type { GameBootstrapData, GameUser, WordCityTile } from "../types";
import { playSfx } from "../utils/arcadeFx";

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
const HEX_NEIGHBORS: Array<[number, number]> = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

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
  const [mode, setMode] = useState<CityActionMode>("expand");
  const [coins, setCoins] = useState<number>(
    Math.min(20, Math.max(1, data.wallet_balance || 20))
  );
  const [selectedPos, setSelectedPos] = useState<{ x: number; y: number } | null>(
    null
  );
  const [bombOrigin, setBombOrigin] = useState<string>("");
  const [colorValue, setColorValue] = useState<string>(
    city.player?.color || "#6366f1"
  );
  const [challengeAnswers, setChallengeAnswers] = useState<Record<string, string>>(
    {}
  );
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

  // Viewport drag & zoom
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const challengeCardRef = useRef<HTMLFormElement | null>(null);
  const alertedChallengeIdRef = useRef<number | null>(null);
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    originOffsetX: number;
    originOffsetY: number;
  }>({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    originOffsetX: 0,
    originOffsetY: 0,
  });
  const [zoom, setZoom] = useState<number>(0.72);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const initializedViewRef = useRef(false);

  const ownedTiles = useMemo(
    () => (city.tiles || []).filter((t) => t.owner_id === user.id),
    [city.tiles, user.id]
  );

  const detectorItem = useMemo(
    () =>
      (data.purchases || []).find(
        (p) => p.product_key === "word_city_detector" && p.status === "inventory"
      ) || null,
    [data.purchases]
  );

  const activeChallenge = city.mine_challenges?.[0] || null;
  const answeredChallengeCount = useMemo(() => {
    if (!activeChallenge) return 0;
    return activeChallenge.questions.filter(
      (q) => Boolean(challengeAnswers[String(q.id)])
    ).length;
  }, [activeChallenge, challengeAnswers]);
  const totalChallengeQuestions = activeChallenge?.questions.length ?? 0;

  // Dramatic entrance sound + scroll focus whenever a mine challenge pops up
  useEffect(() => {
    if (!activeChallenge) {
      alertedChallengeIdRef.current = null;
      return;
    }
    if (alertedChallengeIdRef.current !== activeChallenge.id) {
      alertedChallengeIdRef.current = activeChallenge.id;
      playSfx("mineAlarm");
      if (
        typeof navigator !== "undefined" &&
        typeof navigator.vibrate === "function" &&
        (navigator as unknown as { userActivation?: { hasBeenActive?: boolean } })
          .userActivation?.hasBeenActive
      ) {
        navigator.vibrate([120, 60, 160, 60, 220]);
      }
      window.setTimeout(() => {
        challengeCardRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
      }, 90);
    }
  }, [activeChallenge?.id]);

  useEffect(() => {
    setColorValue(city.player?.color || "#6366f1");
  }, [city.player?.color]);

  useEffect(() => {
    if (ownedTiles.length > 0 && !bombOrigin) {
      setBombOrigin(`${ownedTiles[0].x},${ownedTiles[0].y}`);
    }
  }, [ownedTiles, bombOrigin]);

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
    const viewRadius = Math.max(4, Number(city.settings?.bomb_range || 4));

    for (const point of coords.filter((p) => p.tile?.owner_id === user.id)) {
      for (let dx = -viewRadius; dx <= viewRadius && landCells.length < 1200; dx += 1) {
        for (let dy = -viewRadius; dy <= viewRadius && landCells.length < 1200; dy += 1) {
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

    const focusPoints = coords.filter((p) => p.tile?.owner_id === user.id);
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
      const ownerId = p.tile.owner_id;
      const queue: HexPoint[] = [p];
      const group: HexPoint[] = [];
      visited.add(startKey);
      for (let i = 0; i < queue.length; i += 1) {
        const cur = queue[i];
        group.push(cur);
        for (const [dx, dy] of HEX_NEIGHBORS) {
          const nk = `${cur.x + dx},${cur.y + dy}`;
          const nb = ownedMap.get(nk);
          if (!nb || nb.tile?.owner_id !== ownerId || visited.has(nk)) continue;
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
  }, [city.tiles, city.settings?.bomb_range, user.id]);

  const resetCamera = (targetZoom = 0.72) => {
    const vp = viewportRef.current;
    const vw = vp?.clientWidth || 680;
    const vh = vp?.clientHeight || 420;
    setZoom(targetZoom);
    setPan({
      x: vw / 2 - mapModel.focusX * targetZoom,
      y: vh / 2 - mapModel.focusY * targetZoom,
    });
  };

  useEffect(() => {
    if (!initializedViewRef.current) {
      initializedViewRef.current = true;
      resetCamera(0.72);
    }
  }, [mapModel.focusX, mapModel.focusY]);

  const applyZoom = (factor: number) => {
    const nextZoom = Math.min(1.6, Math.max(0.35, Number((zoom * factor).toFixed(2))));
    const vp = viewportRef.current;
    const vw = vp?.clientWidth || 680;
    const vh = vp?.clientHeight || 420;
    const worldCx = (vw / 2 - pan.x) / zoom;
    const worldCy = (vh / 2 - pan.y) / zoom;
    setZoom(nextZoom);
    setPan({
      x: vw / 2 - worldCx * nextZoom,
      y: vh / 2 - worldCy * nextZoom,
    });
  };

  const selectedTileInfo = useMemo(() => {
    if (!selectedPos) return null;
    const tile = mapModel.tileLookup.get(`${selectedPos.x},${selectedPos.y}`) || null;
    return {
      x: selectedPos.x,
      y: selectedPos.y,
      tile,
      isOwned: tile?.owner_id === user.id,
      isPublic: Boolean(tile && tile.owner_id == null),
      isEnemy: Boolean(tile && tile.owner_id != null && tile.owner_id !== user.id),
      isEmpty: !tile,
    };
  }, [selectedPos, mapModel.tileLookup, user.id]);

  const actionSummary = useMemo(() => {
    const balance = data.wallet_balance;
    const maxMult = Number(city.settings?.max_multiplier || 6);
    const bombRange = Number(city.settings?.bomb_range || 4);
    const teleportCost = Number(city.settings?.teleport_cost || 15);

    if (!city.settings?.enabled) {
      return { valid: false, previewKeys: new Set<string>(), message: "Word City 目前由管理員暫停中。" };
    }
    if (activeChallenge) {
      return { valid: false, previewKeys: new Set<string>(), message: "⚠️ 警報尚未解除！請先完成上方 3 題拆彈挑戰！" };
    }

    if (mode === "teleport") {
      const count = Math.floor(ownedTiles.length / 2);
      const valid = count > 0 && teleportCost > 0 && balance >= teleportCost;
      return {
        valid,
        previewKeys: new Set<string>(),
        message:
          count < 1
            ? "至少需要擁有 2 格領地才能使用隨機傳送。"
            : balance < teleportCost
            ? `遊戲積分不足（需 ${teleportCost} 點）。`
            : `將隨機傳送 ${count} 格己方領地並保留原本 HP，花費 ${teleportCost} 點。`,
      };
    }

    if (!selectedPos) {
      return {
        valid: false,
        previewKeys: new Set<string>(),
        message:
          mode === "expand"
            ? "請先點選地圖上「你的領地」作為擴張中心。"
            : mode === "bomb"
            ? "請先點選地圖上的目標六角格。"
            : "請先點選地圖上已存在的公有地或其他玩家領地。",
      };
    }

    const targetTile = mapModel.tileLookup.get(`${selectedPos.x},${selectedPos.y}`);

    if (mode === "attack") {
      const valid = Boolean(targetTile) && targetTile!.owner_id !== user.id && balance >= 5;
      return {
        valid,
        previewKeys: valid ? new Set([`${selectedPos.x},${selectedPos.y}`]) : new Set<string>(),
        message: !targetTile
          ? "單格攻擊只能指定公有地或其他玩家土地。"
          : targetTile.owner_id === user.id
          ? "不能攻擊自己的土地！"
          : balance < 5
          ? "遊戲積分不足（單格攻擊需 5 點）。"
          : `固定花費 5 點對 (${selectedPos.x}, ${selectedPos.y}) 造成隨機 1–2 HP 傷害；歸零即占領。`,
      };
    }

    const mult = Math.ceil(Math.max(1, coins) / 20);
    if (coins < 1 || coins > balance) {
      return {
        valid: false,
        previewKeys: new Set<string>(),
        message: "投入遊戲積分必須介於 1 與你的餘額之間。",
      };
    }
    if (mult > maxMult) {
      return {
        valid: false,
        previewKeys: new Set<string>(),
        message: `單次倍率不可超過 ×${maxMult}（最多 ${maxMult * 20} 點）。`,
      };
    }

    if (mode === "expand" && (!targetTile || targetTile.owner_id !== user.id)) {
      return {
        valid: false,
        previewKeys: new Set<string>(),
        message: "擴張中心必須是「你自己的領地」喔！",
      };
    }

    if (mode === "bomb") {
      const [ox, oy] = bombOrigin.split(",").map(Number);
      const originTile = mapModel.tileLookup.get(`${ox},${oy}`);
      if (!originTile || originTile.owner_id !== user.id) {
        return { valid: false, previewKeys: new Set<string>(), message: "請先選擇有效的己方發射土地。" };
      }
      if (hexDistance(ox, oy, selectedPos.x, selectedPos.y) > bombRange) {
        return {
          valid: false,
          previewKeys: new Set<string>(),
          message: `目標超出爆彈射程 ${bombRange} 格（請選較近的目標或改發射點）。`,
        };
      }
    }

    const previewKeys = new Set<string>();
    let openCount = 0;
    let publicCount = 0;
    let enemyCount = 0;
    let ownCount = 0;
    for (let tx = selectedPos.x - mult; tx <= selectedPos.x + mult; tx += 1) {
      for (let ty = selectedPos.y - mult; ty <= selectedPos.y + mult; ty += 1) {
        if (hexDistance(tx, ty, selectedPos.x, selectedPos.y) > mult) continue;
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
        } else if (t.owner_id === user.id) {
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
        ? `倍率 ×${mult}（消耗 ${coins} 點）：預覽涵蓋 ${openCount} 空地、${publicCount} 公有地、${enemyCount} 敵方地`
        : `爆彈 ×${mult}（消耗 ${coins} 點）：轟炸 ${publicCount} 公有地、${enemyCount} 敵方地，治療 ${ownCount} 己方地`;

    return { valid: true, previewKeys, message: desc };
  }, [
    city.settings,
    data.wallet_balance,
    activeChallenge,
    mode,
    ownedTiles.length,
    selectedPos,
    mapModel.tileLookup,
    user.id,
    coins,
    bombOrigin,
  ]);

  const handleActionSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!actionSummary.valid) return;
    setBusy(true);
    setFeedback(null);
    try {
      const payload: Record<string, any> = {
        mode,
        coins: Number(coins),
        request_id: uid("city"),
      };
      if (mode !== "teleport" && selectedPos) {
        payload.x = selectedPos.x;
        payload.y = selectedPos.y;
      }
      if (mode === "bomb") {
        const [ox, oy] = bombOrigin.split(",").map(Number);
        payload.origin_x = ox;
        payload.origin_y = oy;
      }
      const res = await apiRequest<{
        coins_spent: number;
        multiplier?: number;
        affected?: number;
        damage?: number;
        moved?: Array<{ to: [number, number] }>;
        mine_challenges?: any[];
      }>("/api/word-city/actions", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      const outcome =
        mode === "teleport" && res.moved?.length
          ? `隨機傳送 ${res.moved.length} 格完成！`
          : mode === "attack"
          ? `單格攻擊造成 ${res.damage ?? 1} HP 傷害！`
          : `行動完成（倍率 ×${res.multiplier ?? 1}，影響 ${res.affected ?? 0} 格）。`;
      const hitMine = Boolean(res.mine_challenges?.length);
      setFeedback({
        text: `${outcome} 已扣除 ${res.coins_spent} 點。${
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
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ correct_count: number }>(
        `/api/word-city/challenges/${activeChallenge.id}`,
        {
          method: "POST",
          body: JSON.stringify({ responses: challengeAnswers }),
        }
      );
      setChallengeAnswers({});
      const defused = res.correct_count === 3;
      setFeedback({
        text: defused
          ? "🎉 3/3 全部答對，地雷已成功拆除！紅色警報解除！"
          : `💥 僅答對 ${res.correct_count}/3 題，地雷引爆並形成 50 HP 公有地結界區！`,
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
      await onSyncNeeded();
    } catch (err: any) {
      setFeedback({ text: err?.message || "更新顏色失敗", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const maxAllowedCoins = Math.max(
    1,
    Math.min(
      120,
      Number(city.settings?.max_multiplier || 6) * 20,
      data.wallet_balance || 20
    )
  );
  const quickCoinPresets = [20, 40, 60, 100].filter((val) => val <= maxAllowedCoins);

  return (
    <section
      className={`game-section page-enter ${
        activeChallenge ? "is-mine-emergency" : ""
      }`}
    >
      {/* Fullscreen flashing crimson border & emergency siren banner portaled to document.body */}
      {activeChallenge &&
        typeof document !== "undefined" &&
        createPortal(
          <>
            <div className="mine-screen-strobe" aria-hidden="true" />
            <div className="mine-hazard-ticker" role="alert">
              <Siren size={18} className="siren-spin" />
              <span>
                ⚠️ DANGER · MINE TRIGGERED · 踩中地雷警報！請立即完成下方 3 題拆彈任務以免引爆周圍七格！
              </span>
              <Siren size={18} className="siren-spin" />
            </div>
          </>,
          document.body
        )}

      <div className="section-hero hero-city glass-panel">
        <div className="hero-copy">
          <span className="eyebrow">HEX TERRITORY STRATEGY · LIVE MAP</span>
          <h1>🏙️ Word City 領土爭奪戰</h1>
          <p>
            開拓六角領土、投擲範圍爆彈或單格突襲！遊戲積分與 25 宮格共用錢包，不會扣除你的{" "}
            <strong>CCSS 本站系統積分</strong>。
          </p>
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
            <span>最大擴張倍率</span>
            <strong>×{city.settings?.max_multiplier || 6}</strong>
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

      {activeChallenge && (
        <form
          ref={challengeCardRef}
          className="glass-panel mine-challenge-card mine-challenge-card--alarm"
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
                  EMERGENCY DEFUSAL PROTOCOL · 引爆威脅中
                </span>
                <h2>💣 緊急警報！踩到隱藏地雷！</h2>
                <p>
                  地雷座標：
                  {activeChallenge.mine_positions
                    .map(([mx, my]) => `(${mx}, ${my})`)
                    .join("、")}{" "}
                  · 必須<strong>全對 3 題</strong>才能安全拆彈，否則周圍 7 格將被炸毀為 50 HP 公有結界！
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
                已完成 {answeredChallengeCount} / {totalChallengeQuestions} 題
              </span>
            </div>
          </div>

          <div className="mine-progress-track" aria-hidden="true">
            <div
              className="mine-progress-fill"
              style={{
                width: `${
                  totalChallengeQuestions > 0
                    ? Math.round(
                        (answeredChallengeCount / totalChallengeQuestions) * 100
                      )
                    : 0
                }%`,
              }}
            />
          </div>

          <div className={`challenge-questions-list scale-${challengeFontScale}`}>
            {activeChallenge.questions.map((q, idx) => {
              const currentAns = challengeAnswers[String(q.id)] || "";
              const isAnswered = Boolean(currentAns);
              return (
                <fieldset
                  key={q.id}
                  className={`challenge-fieldset ${
                    isAnswered ? "is-answered" : "is-pending-danger"
                  }`}
                >
                  <legend>
                    <span
                      className={`q-status-dot ${
                        isAnswered ? "is-done" : "is-alert"
                      }`}
                    >
                      {isAnswered ? "✓" : `!`}
                    </span>
                    第 {idx + 1} 題：{q.prompt}
                  </legend>
                  <div className="challenge-options">
                    {q.options.map((opt, optIdx) => {
                      const picked = currentAns === opt;
                      return (
                        <label
                          key={opt}
                          className={`option-tile ${picked ? "is-selected" : ""}`}
                        >
                          <input
                            type="radio"
                            name={`mine-q-${q.id}`}
                            value={opt}
                            required
                            checked={picked}
                            onChange={() => {
                              playSfx("select");
                              setChallengeAnswers((prev) => ({
                                ...prev,
                                [String(q.id)]: opt,
                              }));
                            }}
                          />
                          <span className="option-letter">
                            {String.fromCharCode(65 + optIdx)}
                          </span>
                          <span className="option-text">{opt}</span>
                          {picked && (
                            <CheckCircle2
                              size={17}
                              className="option-check-icon"
                            />
                          )}
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              );
            })}
          </div>

          <div className="mine-submit-bar">
            <span className="mine-submit-note">
              {answeredChallengeCount === totalChallengeQuestions
                ? "✅ 3 題已全部作答完畢，立即剪斷引線！"
                : `⚠️ 尚有 ${
                    totalChallengeQuestions - answeredChallengeCount
                  } 題未作答，請全部選擇後送出拆彈`}
            </span>
            <button
              type="submit"
              className={`btn ${
                answeredChallengeCount === totalChallengeQuestions
                  ? "btn-defuse-ready"
                  : "btn-danger-pulse"
              }`}
              disabled={busy}
            >
              <ShieldAlert size={17} />
              {busy
                ? "拆彈驗證中..."
                : `提交拆彈答案 (${answeredChallengeCount}/${totalChallengeQuestions})`}
            </button>
          </div>
        </form>
      )}

      <div className="glass-panel city-map-shell">
        <div className="city-map-topbar">
          <div className="card-heading compact">
            <MapIcon size={18} />
            <div>
              <h2>六角領土地圖</h2>
              <p>拖曳平移、滾輪或右上角縮放，點選六角格設定動作目標</p>
            </div>
          </div>

          <div className="map-zoom-controls">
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
              onClick={() => resetCamera(0.72)}
            >
              <LocateFixed size={14} />
              回我領地
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void onSyncNeeded()}
            >
              <RefreshCw size={14} />
              刷新地圖
            </button>
          </div>
        </div>

        <div
          ref={viewportRef}
          className="city-viewport"
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest(".hex-tile")) return;
            dragRef.current = {
              active: true,
              moved: false,
              startX: e.clientX,
              startY: e.clientY,
              originOffsetX: pan.x,
              originOffsetY: pan.y,
            };
          }}
          onPointerMove={(e) => {
            if (!dragRef.current.active) return;
            const dx = e.clientX - dragRef.current.startX;
            const dy = e.clientY - dragRef.current.startY;
            if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
              dragRef.current.moved = true;
            }
            setPan({
              x: dragRef.current.originOffsetX + dx,
              y: dragRef.current.originOffsetY + dy,
            });
          }}
          onPointerUp={() => {
            dragRef.current.active = false;
          }}
          onPointerLeave={() => {
            dragRef.current.active = false;
          }}
          onWheel={(e) => {
            e.preventDefault();
            applyZoom(e.deltaY < 0 ? 1.1 : 0.9);
          }}
        >
          <div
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

            {mapModel.landCells.map(({ tile, x, y, row }) => {
              const key = `${x},${y}`;
              const isSelected = selectedPos?.x === x && selectedPos?.y === y;
              const isPreview = actionSummary.previewKeys.has(key);
              const isDetected = detectedMines?.mines.some(
                ([mx, my]) => mx === x && my === y
              );
              const isOwned = tile?.owner_id === user.id;
              const isPublic = Boolean(tile && tile.owner_id == null);
              const isUnclaimed = !tile;
              const hpPct = tile
                ? Math.max(0, Math.min(100, Number(tile.hp) * 25))
                : 0;
              const terrain = ["🌱", "🌾", "🌿", "🍀"][
                Math.abs(x * 3 + y * 5) % 4
              ];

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
                    playSfx("select");
                    setSelectedPos({ x, y });
                  }}
                  title={`${
                    isUnclaimed
                      ? "可擴張空地"
                      : isPublic
                      ? "公有土地"
                      : `${tile?.display_name || "玩家"}的領地`
                  } (${x}, ${y})`}
                >
                  <span className="hex-emoji">
                    {isDetected
                      ? "💣"
                      : tile?.mine_barrier
                      ? "🛡️"
                      : isOwned
                      ? "🏡"
                      : isUnclaimed
                      ? terrain
                      : isPublic
                      ? "🌳"
                      : "🏰"}
                  </span>
                  {tile && (
                    <span className="hex-hp-track">
                      <i />
                    </span>
                  )}
                  <small>{tile ? `${tile.hp} HP` : `${x},${y}`}</small>
                </button>
              );
            })}
          </div>
        </div>

        {selectedTileInfo && (
          <div className="selected-tile-inspector">
            <div>
              <strong>
                已鎖定座標 ({selectedTileInfo.x}, {selectedTileInfo.y}) ·{" "}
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

        <div className="city-map-footer">
          <div className="map-legend">
            <span>
              <i className="dot-owned" />
              我的領地
            </span>
            <span>
              <i className="dot-open" />
              可擴張空地
            </span>
            <span>
              <i className="dot-selected" />
              已選座標{" "}
              {selectedPos ? `(${selectedPos.x}, ${selectedPos.y})` : "未選"}
            </span>
            <span>
              <i className="dot-preview" />
              範圍預覽
            </span>
          </div>

          {detectorItem ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={!selectedPos || busy}
              onClick={handleDetector}
            >
              <Radar size={15} />
              使用地雷探測器（顯示 5 秒）
            </button>
          ) : (
            <span className="muted-note">
              可在 CCSS 本站「商店」購買一次性地雷探測器
            </span>
          )}
        </div>
      </div>

      <div className="lobby-two-col">
        <form className="glass-panel lobby-card" onSubmit={handleActionSubmit}>
          <div className="card-heading">
            <Compass size={20} />
            <div>
              <h2>執行領土行動</h2>
              <p>先在地圖點選目標座標，再選擇行動與投入積分</p>
            </div>
          </div>

          <div className="action-mode-grid">
            {(
              [
                ["expand", "擴張領地", <Sparkles size={15} key="ex" />],
                ["bomb", "投擲爆彈", <Bomb size={15} key="bm" />],
                ["attack", "單格突襲", <Crosshair size={15} key="at" />],
                ["teleport", "隨機傳送", <Shuffle size={15} key="tp" />],
              ] as Array<[CityActionMode, string, React.ReactNode]>
            ).map(([key, label, icon]) => (
              <button
                key={key}
                type="button"
                className={`mode-chip-btn ${mode === key ? "active" : ""}`}
                onClick={() => {
                  playSfx("select");
                  setMode(key);
                }}
              >
                {icon}
                <span>{label}</span>
              </button>
            ))}
          </div>

          {(mode === "expand" || mode === "bomb") && (
            <div className="field-label">
              <span>
                投入遊戲積分（每 20 點 +1 倍率，目前 ×
                {Math.ceil(Math.max(1, coins) / 20)}）
              </span>
              {quickCoinPresets.length > 0 && (
                <div className="coin-preset-row">
                  {quickCoinPresets.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`chip-btn ${coins === preset ? "active" : ""}`}
                      onClick={() => setCoins(preset)}
                    >
                      {preset} 點 (×{Math.ceil(preset / 20)})
                    </button>
                  ))}
                </div>
              )}
              <input
                type="number"
                className="text-input"
                min={1}
                max={maxAllowedCoins}
                value={coins}
                onChange={(e) => setCoins(Number(e.target.value) || 1)}
              />
            </div>
          )}

          {mode === "bomb" && (
            <label className="field-label">
              <span>爆彈發射點（自己的土地）</span>
              <select
                className="select-input"
                value={bombOrigin}
                onChange={(e) => setBombOrigin(e.target.value)}
              >
                {ownedTiles.map((tile) => (
                  <option
                    key={`${tile.x},${tile.y}`}
                    value={`${tile.x},${tile.y}`}
                  >
                    ({tile.x}, {tile.y}) · {tile.hp} HP
                  </option>
                ))}
              </select>
            </label>
          )}

          <div
            className={`action-preview-box ${
              actionSummary.valid ? "is-ready" : "is-warn"
            }`}
          >
            {actionSummary.message}
          </div>

          <button
            type="submit"
            className="btn btn-primary btn-full"
            disabled={!actionSummary.valid || busy}
          >
            {busy ? "同步執行中..." : "確認執行 Word City 行動"}
          </button>
        </form>

        <div className="glass-panel lobby-card">
          <div className="card-heading">
            <Palette size={20} />
            <div>
              <h2>領地外觀與規則速覽</h2>
              <p>設定地圖上屬於你的領地旗幟顏色</p>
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

          <ul className="rules-compact-list">
            <li>
              <strong>擴張：</strong>選自己土地為中心，1–20 點 ×1、每增 20 點倍率 +1，自動占領空地與公有地，並有機會觸發隱藏地雷（30%）。
            </li>
            <li>
              <strong>爆彈：</strong>選發射點與射程內目標，對敵方與公有地造成倍率傷害，同時治療己方土地 HP！
            </li>
            <li>
              <strong>單格突襲：</strong>固定 5 點造成 1–2 HP 傷害，HP 歸零立即易主。
            </li>
            <li>
              <strong>隨機傳送：</strong>花費 {city.settings?.teleport_cost || 15} 點隨機搬遷一半領地，保有原 HP。
            </li>
          </ul>
        </div>
      </div>
    </section>
  );
};
