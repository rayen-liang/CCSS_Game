import React, { useMemo, useRef, useState } from "react";
import confetti from "canvas-confetti";
import {
  Award,
  Disc3,
  Flame,
  Grid2x2,
  History,
  ShoppingBag,
  Sparkles,
  Swords,
  Zap,
} from "lucide-react";
import { apiRequest, uid } from "../api";
import type { GameBootstrapData, WheelSpinRecord } from "../types";
import { playSfx } from "../utils/arcadeFx";

interface WheelArenaProps {
  data: GameBootstrapData;
  onSyncNeeded: () => Promise<void> | void;
}

interface WheelSegment {
  id: string;
  label: string;
  points: number | null;
  color: string;
}

const WHEEL_SEGMENTS: WheelSegment[] = [
  { id: "pts-10", label: "+10 分", points: 10, color: "#6366f1" },
  { id: "badge", label: "🐾 徽章", points: 0, color: "#f43f5e" },
  { id: "pts-20", label: "+20 分", points: 20, color: "#0ea5e9" },
  { id: "pts-30", label: "+30 分", points: 30, color: "#10b981" },
  { id: "pts-40", label: "+40 分", points: 40, color: "#f59e0b" },
  { id: "pts-50", label: "+50 分", points: 50, color: "#8b5cf6" },
  { id: "pts-60", label: "+60 分", points: 60, color: "#ec4899" },
  { id: "pts-70", label: "+70 分", points: 70, color: "#14b8a6" },
];

const BADGE_PREVIEW_LIST = [
  { key: "animal-taiwan-macaque", title: "台灣獼猴", icon: "🐒" },
  { key: "animal-taiwan-serow", title: "台灣長鬃山羊", icon: "🐐" },
  { key: "animal-taiwan-blue-magpie", title: "台灣藍鵲", icon: "🐦" },
  { key: "animal-mikado-pheasant", title: "帝雉", icon: "🦚" },
  { key: "animal-swinhoes-pheasant", title: "藍腹鷴", icon: "🐓" },
  { key: "animal-taiwan-partridge", title: "台灣山鷓鴣", icon: "🐤" },
  { key: "animal-taiwan-bamboo-partridge", title: "台灣竹雞", icon: "🐥" },
  { key: "animal-taiwan-barbet", title: "台灣擬啄木", icon: "🦜" },
  { key: "animal-taiwan-yuhina", title: "冠羽畫眉", icon: "🐦" },
  { key: "animal-taiwan-hwamei", title: "台灣噪眉", icon: "🎶" },
  { key: "animal-taiwan-whistling-thrush", title: "台灣紫嘯鶇", icon: "🪶" },
  { key: "animal-taiwan-liocichla", title: "台灣藪鳥", icon: "🧡" },
  { key: "animal-taiwan-rosefinch", title: "台灣朱雀", icon: "🐦" },
  { key: "animal-alishan-bush-warbler", title: "台灣叢樹鶯", icon: "🌿" },
  { key: "animal-taiwan-salamander", title: "台灣山椒魚", icon: "🦎" },
  { key: "animal-alishan-salamander", title: "阿里山山椒魚", icon: "🌲" },
  { key: "animal-nanhut-salamander", title: "南湖山椒魚", icon: "🏔️" },
  { key: "animal-sonanis-salamander", title: "楚南氏山椒魚", icon: "💧" },
  { key: "animal-guanwu-salamander", title: "觀霧山椒魚", icon: "🌫️" },
  { key: "animal-broad-tailed-swallowtail", title: "寬尾鳳蝶", icon: "🦋" },
];

const SLICE_DEG = 360 / WHEEL_SEGMENTS.length;

const SOURCE_LABELS: Record<string, string> = {
  battle: "⚔️ 對戰勝場免費轉盤",
  grid: "🟦 25宮格 / 👑 Omega Boss 免費轉盤",
  streak: "🔥 連續登入免費轉盤",
  milestone: "🏆 里程碑高倍轉盤",
  standard: "🎡 一般轉盤",
};

export const WheelArena: React.FC<WheelArenaProps> = ({ data, onSyncNeeded }) => {
  const [spinning, setSpinning] = useState(false);
  const [rotationDeg, setRotationDeg] = useState(0);
  const [revealedResult, setRevealedResult] = useState<WheelSpinRecord | null>(
    null
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const rotationRef = useRef(0);

  const bd = data.free_wheel_breakdown || {
    battle: 0,
    grid_and_boss: data.grid_reward_spins || 0,
    streak: 0,
    world_boss_badge: 0,
    world_boss_normal: 0,
  };
  const wbBadgeSpins = bd.world_boss_badge ?? 0;
  const wbNormalSpins = bd.world_boss_normal ?? 0;
  const sharedFree = bd.battle + bd.grid_and_boss + bd.streak;
  const badgeModeFree = sharedFree + wbBadgeSpins;
  const pointsModeFree = sharedFree + wbNormalSpins;
  const totalFree =
    data.free_wheel_count ?? sharedFree + wbBadgeSpins + wbNormalSpins;
  const ownedBadgesSet = useMemo(
    () => new Set(data.owned_animal_badges || []),
    [data.owned_animal_badges]
  );

  const conicGradient = useMemo(() => {
    const stops = WHEEL_SEGMENTS.map((seg, i) => {
      const start = i * SLICE_DEG;
      const end = (i + 1) * SLICE_DEG;
      return `${seg.color} ${start}deg ${end}deg`;
    });
    return `conic-gradient(from 0deg, ${stops.join(", ")})`;
  }, []);

  const triggerSpin = async (mode: "badge" | "points") => {
    if (spinning) return;
    setSpinning(true);
    setErrorMsg(null);
    setRevealedResult(null);
    playSfx("select");

    try {
      const res = await apiRequest<WheelSpinRecord>("/api/wheel/spin", {
        method: "POST",
        body: JSON.stringify({
          request_id: uid("wheel_spin_game"),
          mode,
        }),
      });

      const targetIndex = res.badge_key
        ? 1
        : Math.max(
            0,
            WHEEL_SEGMENTS.findIndex((s) => s.points === Number(res.points_awarded))
          );

      // Slice center is at targetIndex * SLICE_DEG + SLICE_DEG / 2; to align with top pointer (0 deg):
      const sliceCenterAngle = targetIndex * SLICE_DEG + SLICE_DEG / 2;
      const desiredMod = (360 - sliceCenterAngle) % 360;
      const currentMod = ((rotationRef.current % 360) + 360) % 360;
      const deltaMod = (desiredMod - currentMod + 360) % 360;
      const nextDeg = rotationRef.current + 360 * 5 + deltaMod;
      rotationRef.current = nextDeg;
      setRotationDeg(nextDeg);

      window.setTimeout(async () => {
        setSpinning(false);
        setRevealedResult(res);
        playSfx("success");
        confetti({
          particleCount: res.animal_badge ? 120 : 75,
          spread: 80,
          origin: { y: 0.6 },
        });
        await onSyncNeeded();
      }, 3650);
    } catch (err: any) {
      setSpinning(false);
      setErrorMsg(err?.message || "轉盤啟動失敗，請稍後再試");
    }
  };

  return (
    <section className="game-section page-enter">
      <div className="section-hero hero-wheel glass-panel">
        <div className="hero-copy">
          <span className="eyebrow">LUCKY SPIN STATION · 遊戲獎勵同步轉盤</span>
          <h1>🎡 競技場幸運轉盤</h1>
          <p>
            你在 <strong>英語對戰</strong>、<strong>25 宮格連線</strong> 與{" "}
            <strong>LV.4 Omega 大帝</strong> 贏得的免費轉盤都能直接在這裡轉！抽中的{" "}
            <strong>系統積分</strong> 與 <strong>20 種台灣特有種動物徽章</strong> 會即時寫入與 CCSS 本站共用的資料庫。
          </p>
        </div>

        <div className="hero-metrics-grid">
          <div className="metric-box">
            <span>可用免費轉盤</span>
            <strong className={totalFree > 0 ? "highlight-amber" : ""}>
              {totalFree} 次
            </strong>
          </div>
          <div className="metric-box">
            <span>系統總積分</span>
            <strong>{data.system_score}</strong>
          </div>
          <div className="metric-box">
            <span>商店餘額</span>
            <strong>{data.shop_balance}</strong>
          </div>
          <div className="metric-box">
            <span>台灣動物徽章</span>
            <strong>{ownedBadgesSet.size} / 20</strong>
          </div>
        </div>
      </div>

      {/* Free Spin Source Breakdown Pills */}
      <div className="glass-panel wheel-sources-strip">
        <div className="source-chip">
          <Swords size={16} />
          <span>對戰勝場免費券：</span>
          <strong>{bd.battle} 次</strong>
        </div>
        <div className="source-chip">
          <Grid2x2 size={16} />
          <span>25 宮格 & Omega Boss：</span>
          <strong>{bd.grid_and_boss} 次</strong>
        </div>
        <div className="source-chip">
          <Flame size={16} />
          <span>連續登入免費券：</span>
          <strong>{bd.streak} 次</strong>
        </div>
        <div className="source-chip">
          <span>👹 魔王徽章轉盤券：</span>
          <strong>{wbBadgeSpins} 次</strong>
        </div>
        <div className="source-chip">
          <span>🎫 魔王普通轉盤券：</span>
          <strong>{wbNormalSpins} 張</strong>
        </div>
      </div>

      {errorMsg && (
        <div className="alert-banner alert-error" role="alert">
          {errorMsg}
        </div>
      )}

      <div className="wheel-main-grid">
        {/* Left: Visual Neon Wheel */}
        <div className="glass-panel wheel-stage-card">
          <div className={`arcade-wheel-stage ${spinning ? "is-spinning" : ""}`}>
            <div className="arcade-wheel-pointer" aria-hidden="true">
              ▼
            </div>
            <div className="arcade-wheel-rim">
              {Array.from({ length: 16 }, (_, i) => (
                <span
                  key={i}
                  className="arcade-rim-bulb"
                  style={{ "--bulb-angle": `${i * 22.5}deg` } as React.CSSProperties}
                />
              ))}
              <div
                className="arcade-wheel-rotor"
                style={{
                  background: conicGradient,
                  transform: `rotate(${rotationDeg}deg)`,
                }}
              >
                {WHEEL_SEGMENTS.map((seg, idx) => (
                  <span
                    key={seg.id}
                    className="arcade-wheel-label"
                    style={
                      {
                        "--label-rot": `${idx * SLICE_DEG + SLICE_DEG / 2}deg`,
                      } as React.CSSProperties
                    }
                  >
                    {seg.label}
                  </span>
                ))}
              </div>
              <button
                type="button"
                className="arcade-wheel-hub"
                disabled={spinning}
                onClick={() => void triggerSpin("badge")}
                title="點擊立即轉動"
              >
                <Disc3 size={22} className={spinning ? "spin-fast" : ""} />
                <span>{spinning ? "抽取中" : "SPIN"}</span>
              </button>
            </div>
          </div>

          {revealedResult && (
            <div
              className={`wheel-reward-card ${
                revealedResult.animal_badge ? "is-badge-win" : ""
              }`}
              role="status"
            >
              <div className="reward-card-icon">
                {revealedResult.animal_badge
                  ? revealedResult.animal_badge.icon
                  : "✨"}
              </div>
              <div>
                <span className="eyebrow">
                  {SOURCE_LABELS[revealedResult.wheel_type] || "轉盤結果"}
                </span>
                <h3>
                  {revealedResult.animal_badge
                    ? `恭喜抽中稀有徽章「${revealedResult.animal_badge.title}」！`
                    : `獲得 +${revealedResult.points_awarded} 系統積分！`}
                </h3>
                <p>
                  {revealedResult.animal_badge
                    ? `${revealedResult.animal_badge.caption}（已同步收藏至 CCSS 本站徽章櫃）`
                    : `最新系統總積分：${revealedResult.score ?? data.system_score} 分（已與 CCSS 本站同步）`}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Right: Spin Action Cards */}
        <div className="wheel-controls-stack">
          {badgeModeFree > 0 && (
            <article className="glass-panel wheel-option-card tone-free">
              <div className="option-card-head">
                <span className="option-emoji">🎁</span>
                <div>
                  <span className="eyebrow">BADGE FREE SPINS · 含徽章免費轉盤</span>
                  <h2>使用免費徽章轉盤（還有 {badgeModeFree} 次）</h2>
                </div>
              </div>
              <p>
                <strong>0 積分消耗！</strong> 可隨機獲得 +10～+50 系統積分，且有{" "}
                <strong>1/6 機率</strong> 抽中尚未收藏的台灣特有種動物徽章！
              </p>
              <button
                type="button"
                className="btn btn-primary btn-full btn-ready-pulse"
                disabled={spinning}
                onClick={() => void triggerSpin("badge")}
              >
                <Sparkles size={17} />
                {spinning ? "轉盤旋轉中..." : `立即使用免費徽章轉盤 (剩 ${badgeModeFree} 次)`}
              </button>
            </article>
          )}

          {wbNormalSpins > 0 && (
            <article className="glass-panel wheel-option-card tone-points">
              <div className="option-card-head">
                <span className="option-emoji">🎫</span>
                <div>
                  <span className="eyebrow">WORLD BOSS TICKETS · 普通轉盤券</span>
                  <h2>使用魔王普通轉盤券（還有 {wbNormalSpins} 張）</h2>
                </div>
              </div>
              <p>
                <strong>0 積分消耗！</strong> 來自世界 Boss 結算獎勵，100% 抽中 +10～+50 系統積分！
              </p>
              <button
                type="button"
                className="btn btn-secondary btn-full btn-ready-pulse"
                disabled={spinning}
                onClick={() => void triggerSpin("points")}
              >
                <Zap size={16} />
                {spinning ? "轉盤旋轉中..." : `立即使用普通轉盤券 (剩 ${wbNormalSpins} 張)`}
              </button>
            </article>
          )}

          <article className="glass-panel wheel-option-card tone-badge">
            <div className="option-card-head">
              <span className="option-emoji">🐾</span>
              <div>
                <span className="eyebrow">BADGE & POINTS · 扣 150 商店積分</span>
                <h2>抽選台灣特有種動物徽章</h2>
              </div>
            </div>
            <p>
              {badgeModeFree > 0
                ? "有免費徽章轉盤次數時會優先使用；用完後每次消耗 150 商店積分（不扣系統積分）。"
                : "每次消耗 150 商店積分（不扣系統積分），1/6 機率獲得不重複動物徽章，其餘贈送 +10～+50 系統積分。"}
            </p>
            <button
              type="button"
              className="btn btn-primary btn-full"
              disabled={spinning || (badgeModeFree === 0 && data.shop_balance < 150)}
              onClick={() => void triggerSpin("badge")}
            >
              <ShoppingBag size={16} />
              {spinning
                ? "轉盤旋轉中..."
                : badgeModeFree > 0
                ? `使用免費次數抽徽章／積分 (剩 ${badgeModeFree})`
                : data.shop_balance < 150
                ? `商店積分不足 (${data.shop_balance} / 150)`
                : "消耗 150 商店積分轉動（含徽章）"}
            </button>
          </article>

          <article className="glass-panel wheel-option-card tone-points">
            <div className="option-card-head">
              <span className="option-emoji">⚡</span>
              <div>
                <span className="eyebrow">PURE POINTS · 扣 40 系統積分</span>
                <h2>小額拚系統積分（普通純積分轉盤）</h2>
              </div>
            </div>
            <p>
              {pointsModeFree > 0
                ? `目前有 ${pointsModeFree} 次可用免費／普通券優先消耗；用完後每次消耗 40 系統積分。`
                : "每次消耗 40 系統積分，100% 抽中 +10～+50（里程碑達標抽 +30～+70）系統積分！"}
            </p>
            <button
              type="button"
              className="btn btn-secondary btn-full"
              disabled={spinning || (pointsModeFree === 0 && data.system_score < 40)}
              onClick={() => void triggerSpin("points")}
            >
              <Zap size={16} />
              {spinning
                ? "轉盤旋轉中..."
                : pointsModeFree > 0
                ? `使用普通／免費轉盤券 (剩 ${pointsModeFree})`
                : data.system_score < 40
                ? `系統積分不足 (${data.system_score} / 40)`
                : "消耗 40 系統積分轉動（純積分）"}
            </button>
          </article>
        </div>
      </div>

      {/* Animal Badges Collection Progress + Recent Spins */}
      <div className="lobby-two-col">
        <div className="glass-panel lobby-card">
          <div className="card-heading">
            <Award size={20} />
            <div>
              <h2>🐾 台灣特有種動物徽章進度（{ownedBadgesSet.size} / 20）</h2>
              <p>在這裡或 CCSS 主站抽中的動物徽章會共用永久保存</p>
            </div>
          </div>

          <div className="mini-badge-grid">
            {BADGE_PREVIEW_LIST.map((b) => {
              const unlocked = ownedBadgesSet.has(b.key);
              return (
                <div
                  key={b.key}
                  className={`mini-badge-tile ${unlocked ? "is-unlocked" : "is-locked"}`}
                  title={b.title}
                >
                  <span className="mini-badge-icon">{b.icon}</span>
                  <small>{unlocked ? b.title : "未解鎖"}</small>
                </div>
              );
            })}
          </div>
        </div>

        <div className="glass-panel lobby-card">
          <div className="card-heading">
            <History size={20} />
            <div>
              <h2>🕘 最近轉盤紀錄</h2>
              <p>顯示最近 8 次轉盤抽獎紀錄（與本站共用帳本）</p>
            </div>
          </div>

          {!data.recent_spins?.length ? (
            <div className="empty-state">
              <Disc3 size={24} />
              <p>目前還沒有轉盤紀錄，打贏對戰或湊齊 25 宮格連線後就來試試手氣吧！</p>
            </div>
          ) : (
            <div className="spin-history-list">
              {data.recent_spins.map((sp, i) => {
                const matchedBadge = sp.badge_key
                  ? BADGE_PREVIEW_LIST.find((b) => b.key === sp.badge_key)
                  : null;
                return (
                  <div key={sp.id ?? i} className="spin-history-row">
                    <div>
                      <strong>
                        {SOURCE_LABELS[sp.wheel_type] || sp.wheel_type}
                      </strong>
                      <small>
                        {sp.shop_points_spent > 0
                          ? `消耗 ${sp.shop_points_spent} 商店積分`
                          : sp.points_spent > 0
                          ? `消耗 ${sp.points_spent} 系統積分`
                          : "免費獎勵次數"}
                      </small>
                    </div>
                    <span className="spin-history-prize">
                      {matchedBadge
                        ? `${matchedBadge.icon} ${matchedBadge.title}`
                        : `+${sp.points_awarded} 系統積分`}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
