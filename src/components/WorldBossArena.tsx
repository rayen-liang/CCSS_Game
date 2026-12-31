import React, { useCallback, useEffect, useRef, useState } from "react";
import confetti from "canvas-confetti";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Crown,
  Disc3,
  DoorOpen,
  Flame,
  Heart,
  HeartCrack,
  Loader2,
  Shield,
  ShoppingBag,
  Skull,
  Sparkles,
  Swords,
  Users,
  X,
  Zap,
} from "lucide-react";
import { apiRequest, formatClockCountdown } from "../api";
import type { GameBootstrapData, GameTab, GameUser, WorldBossStatePayload } from "../types";
import { playSfx } from "../utils/arcadeFx";
import { LevelAvatar } from "../utils/ccssLevel";
import { QuestionSourcePicker } from "./QuestionSourcePicker";
import { SentenceBuilderWidget } from "./SentenceBuilderWidget";

interface WorldBossArenaProps {
  user: GameUser;
  data: GameBootstrapData;
  onSyncNeeded: () => Promise<void> | void;
  onSelectTab?: (tab: GameTab) => void;
}

export const WorldBossArena: React.FC<WorldBossArenaProps> = ({
  user,
  data,
  onSyncNeeded,
  onSelectTab,
}) => {
  const [raid, setRaid] = useState<WorldBossStatePayload | null>(null);
  const [selectedRaidKey, setSelectedRaidKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedAnswer, setSelectedAnswer] = useState("");
  const [counterAnswer, setCounterAnswer] = useState("");
  const [fontScale, setFontScale] = useState<"sm" | "md" | "lg">("md");
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [questionElapsedMs, setQuestionElapsedMs] = useState(0);
  const [bossAttackFx, setBossAttackFx] = useState<{ livesLost: number } | null>(null);
  const [playerHitFx, setPlayerHitFx] = useState<{ damage: number } | null>(null);
  const [lastOutcomeBanner, setLastOutcomeBanner] = useState<{
    text: string;
    tone: "success" | "error" | "info";
  } | null>(null);
  const [showEarlyExitConfirm, setShowEarlyExitConfirm] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const attackShownAtRef = useRef<number>(performance.now());
  const lastAttackQIdRef = useRef<number | null>(null);
  const lastCounterQIdRef = useRef<number | null>(null);
  const summonZeroSyncedRef = useRef<string | null>(null);

  const syncRaidState = useCallback(async (showLoader = false, overrideKey?: string | null) => {
    if (showLoader) setLoading(true);
    try {
      const targetKey = overrideKey !== undefined ? overrideKey : selectedRaidKey;
      const qs = targetKey ? `?raid_key=${encodeURIComponent(targetKey)}` : "";
      const next = await apiRequest<WorldBossStatePayload>(`/api/world-boss/state${qs}`);
      setRaid(next);
      setClockOffsetMs(0);
      if (next.latest_settlement) {
        void onSyncNeeded();
      }
    } catch (err: any) {
      setError(err?.message || "無法載入世界 Boss 討伐狀態");
    } finally {
      if (showLoader) setLoading(false);
    }
  }, [onSyncNeeded, selectedRaidKey]);

  useEffect(() => {
    void syncRaidState(true);
    if (document.hidden) return;
    const poll = window.setInterval(() => {
      if (document.hidden) return;
      void syncRaidState(false);
    }, 5000);
    return () => window.clearInterval(poll);
  }, [syncRaidState]);

  // Smooth 1s local tick for schedule / summon / next-strike countdowns
  useEffect(() => {
    const t = window.setInterval(() => {
      setClockOffsetMs((prev) => prev + 1000);
    }, 1000);
    return () => window.clearInterval(t);
  }, []);

  // Auto-transition from 1-min summoning countdown straight into active raid
  useEffect(() => {
    if (!raid?.is_summoning) return;
    const remain = Math.max(0, (raid.ms_until_open ?? 0) - clockOffsetMs);
    if (remain <= 0 && summonZeroSyncedRef.current !== raid.raid_key) {
      summonZeroSyncedRef.current = raid.raid_key;
      void syncRaidState(false, raid.raid_key);
    }
  }, [raid?.is_summoning, raid?.ms_until_open, raid?.raid_key, clockOffsetMs, syncRaidState]);

  const attackQ = raid?.participant?.pending_attack_q ?? null;
  const counterQ = raid?.participant?.pending_boss_counter ?? null;

  useEffect(() => {
    const nextId = attackQ?.id ?? null;
    if (nextId !== lastAttackQIdRef.current) {
      lastAttackQIdRef.current = nextId;
      setSelectedAnswer("");
      if (nextId !== null) {
        attackShownAtRef.current = performance.now();
        setQuestionElapsedMs(0);
      }
    }
  }, [attackQ?.id]);

  useEffect(() => {
    const nextId = counterQ?.id ?? null;
    if (nextId !== lastCounterQIdRef.current) {
      lastCounterQIdRef.current = nextId;
      setCounterAnswer("");
      if (nextId !== null) {
        playSfx("mineAlarm");
      }
    }
  }, [counterQ?.id]);

  useEffect(() => {
    if (!attackQ) return;
    const t = window.setInterval(() => {
      setQuestionElapsedMs(Math.max(0, performance.now() - attackShownAtRef.current));
    }, 150);
    return () => window.clearInterval(t);
  }, [attackQ]);

  const comboStreak = raid?.participant?.combo_streak ?? 0;
  const rageBonusPreview = Math.min(15, Math.max(0, comboStreak) * 3);
  const estimatedDmg = raid?.participant?.max_damage_active
    ? 50
    : Math.max(
        1,
        Math.min(50, Math.round(50 - ((Math.max(1000, questionElapsedMs) - 1000) / 19000) * 49) + rageBonusPreview)
      );

  const inventoryCounts = {
    revive: (data.purchases || []).filter((p) => p.product_key === "world_boss_revive" && p.status === "inventory").length,
    maxDmg: (data.purchases || []).filter((p) => p.product_key === "world_boss_max_dmg" && p.status === "inventory").length,
    combo: (data.purchases || []).filter((p) => p.product_key === "boss_combo_charge" && p.status === "inventory").length,
    summon: (data.purchases || []).filter((p) => p.product_key === "world_boss_summon" && p.status === "inventory").length,
  };

  const handleJoin = async () => {
    setBusy(true);
    setError(null);
    playSfx("select");
    try {
      const next = await apiRequest<WorldBossStatePayload>("/api/world-boss/join", {
        method: "POST",
        body: JSON.stringify({ raid_key: raid?.raid_key }),
      });
      setRaid(next);
    } catch (err: any) {
      setError(err?.message || "加入魔王討伐戰失敗");
    } finally {
      setBusy(false);
    }
  };

  const handleUseBossItem = async (productKey: "world_boss_revive" | "world_boss_max_dmg" | "boss_combo_charge") => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setLastOutcomeBanner(null);
    try {
      const next = await apiRequest<WorldBossStatePayload>("/api/world-boss/use-item", {
        method: "POST",
        body: JSON.stringify({ raid_key: raid?.raid_key, product_key: productKey }),
      });
      setRaid(next);
      playSfx("success");
      setLastOutcomeBanner({
        text: next.item_effect_message || "道具啟動成功！",
        tone: "info",
      });
      await onSyncNeeded();
    } catch (err: any) {
      playSfx("mineAlarm");
      setError(err?.message || "使用魔王道具失敗");
    } finally {
      setBusy(false);
    }
  };

  const handleSummonBoss = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setLastOutcomeBanner(null);
    try {
      const next = await apiRequest<WorldBossStatePayload>("/api/world-boss/summon", {
        method: "POST",
      });
      setSelectedRaidKey(next.raid_key);
      setRaid(next);
      setClockOffsetMs(0);
      summonZeroSyncedRef.current = null;
      playSfx("success");
      setLastOutcomeBanner({
        text: "🕯️ 無限時魔王召喚成功！已進入 1 分鐘降臨倒數，倒數結束後全員有 1 小時可討伐（今日 19:00 原場仍照常登場）！",
        tone: "info",
      });
      await onSyncNeeded();
    } catch (err: any) {
      playSfx("mineAlarm");
      setError(err?.message || "召喚魔王失敗");
    } finally {
      setBusy(false);
    }
  };

  const handleStartAttack = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setLastOutcomeBanner(null);
    playSfx("select");
    try {
      const next = await apiRequest<WorldBossStatePayload>("/api/world-boss/attack/start", {
        method: "POST",
        body: JSON.stringify({ raid_key: raid?.raid_key }),
      });
      setRaid(next);
      setClockOffsetMs(0);
    } catch (err: any) {
      setError(err?.message || "發起攻擊失敗");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitAttackAnswer = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!attackQ || !selectedAnswer.trim() || busy) return;
    setBusy(true);
    setError(null);
    const clientElapsedMs = Math.round(performance.now() - attackShownAtRef.current);
    try {
      const res = await apiRequest<WorldBossStatePayload>("/api/world-boss/attack/answer", {
        method: "POST",
        body: JSON.stringify({
          raid_key: raid?.raid_key,
          response: selectedAnswer,
          client_elapsed_ms: clientElapsedMs,
        }),
      });
      setRaid(res);
      setClockOffsetMs(0);
      setSelectedAnswer("");
      const out = res.last_outcome;
      if (out?.kind === "attack") {
        if (out.is_correct) {
          playSfx("success");
          setPlayerHitFx({ damage: out.damage || 0 });
          window.setTimeout(() => setPlayerHitFx(null), 1300);
          setLastOutcomeBanner({
            text: out.max_damage_used
              ? `⚡ 最大傷害發動！必殺命中魔王打出滿額 -${out.damage} HP 傷害！`
              : `⚔️ 精準命中！耗時 ${((out.elapsed_ms || 1000) / 1000).toFixed(1)}s，連擊 ${out.combo_streak || 0} ×，對魔王造成 -${out.damage} HP 傷害${(out.rage_bonus || 0) > 0 ? `（連擊加成 +${out.rage_bonus}）` : ""}！`,
            tone: "success",
          });
          if (res.event.status === "defeated") {
            confetti({ particleCount: 150, spread: 95, origin: { y: 0.55 } });
            await onSyncNeeded();
          }
        } else if (out.shield_blocked) {
          playSfx("select");
          setLastOutcomeBanner({
            text: `🛡️ 答錯但「免死金牌護盾」發動！成功抵銷本次扣命！（正解：${out.correct_answer}）`,
            tone: "info",
          });
          void onSyncNeeded();
        } else {
          playSfx("mineAlarm");
          setLastOutcomeBanner({
            text: `❌ 攻擊失誤！扣除 1 條命（正解：${out.correct_answer}）`,
            tone: "error",
          });
          void onSyncNeeded();
        }
      }
    } catch (err: any) {
      setError(err?.message || "送出攻擊答案失敗");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitCounterAnswer = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!counterQ || !counterAnswer.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<WorldBossStatePayload>("/api/world-boss/counter/answer", {
        method: "POST",
        body: JSON.stringify({ raid_key: raid?.raid_key, response: counterAnswer }),
      });
      setRaid(res);
      setClockOffsetMs(0);
      setCounterAnswer("");
      const out = res.last_outcome;
      if (out?.kind === "counter") {
        if (out.dodged) {
          playSfx("success");
          setLastOutcomeBanner({
            text: "🛡️ 成功閃避暗夜魔王的致命突襲！生命無傷！",
            tone: "success",
          });
        } else if (out.shield_blocked) {
          playSfx("select");
          setLastOutcomeBanner({
            text: `🛡️ 閃避失敗但「免死金牌護盾」吸收全部反擊傷害！損失 0 條命（正解：${out.correct_answer}）`,
            tone: "info",
          });
          void onSyncNeeded();
        } else {
          const lost = out.lives_lost || 1;
          playSfx("boom");
          setBossAttackFx({ livesLost: lost });
          window.setTimeout(() => setBossAttackFx(null), 1850);
          setLastOutcomeBanner({
            text: `💥 閃避失敗！暗夜魔王狂暴劈砍，損失 ${lost} 條命！（正解：${out.correct_answer}）`,
            tone: "error",
          });
          void onSyncNeeded();
        }
      }
    } catch (err: any) {
      setError(err?.message || "送出閃避答案失敗");
    } finally {
      setBusy(false);
    }
  };

  const handleEarlyExit = async () => {
    const me = raid?.participant;
    if (!me || me.settled || busy) return;
    setShowEarlyExitConfirm(true);
  };

  const confirmEarlyExit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<WorldBossStatePayload>("/api/world-boss/exit", {
        method: "POST",
        body: JSON.stringify({ raid_key: raid?.raid_key }),
      });
      setRaid(res);
      playSfx("success");
      setShowEarlyExitConfirm(false);
      await onSyncNeeded();
    } catch (err: any) {
      setError(err?.message || "提前退出結算失敗");
    } finally {
      setBusy(false);
    }
  };

  if (loading && !raid) {
    return (
      <div className="glass-panel loading-card inline-loader">
        <Loader2 size={26} className="spin-fast" />
        <span>正在同步暗夜魔王共戰祭壇...</span>
      </div>
    );
  }

  const ev = raid?.event;
  const me = raid?.participant ?? null;
  const maxHp = ev?.max_hp || 30000;
  const currentHp = ev?.current_hp ?? 30000;
  const hpPct = Math.max(0, Math.min(100, (currentHp / maxHp) * 100));
  const isSummoning = Boolean(raid?.is_summoning);
  const isOpen = Boolean(raid?.is_open);
  const isDefeated = ev?.status === "defeated" || currentHp <= 0;
  const msUntilOpen = Math.max(0, (raid?.ms_until_open ?? 0) - clockOffsetMs);
  const msUntilClose = Math.max(0, (raid?.ms_until_close ?? 0) - clockOffsetMs);
  const msUntilDailyOpen = Math.max(0, (raid?.ms_until_daily_open ?? raid?.ms_until_open ?? 0) - clockOffsetMs);
  const nextStrikeMs = me ? Math.max(0, me.next_strike_in_ms - clockOffsetMs) : 300000;
  const onlineCount = (raid?.online_players || []).filter((p) => p.is_online).length;
  const availableRaids = raid?.available_raids || [];
  const bossPhase =
    hpPct <= 33 ? "rage" : hpPct <= 66 ? "warning" : "stable";
  const bossImage = raid?.boss_image || "/world-boss-krampus.jpg";
  const bossElement =
    bossImage.includes("nox") ? "shadow"
    : bossImage.includes("volt") ? "storm"
    : bossImage.includes("cinder") ? "fire"
    : bossImage.includes("tempest") ? "wind"
    : bossImage.includes("tide") ? "water"
    : bossImage.includes("ygg") ? "nature"
    : "dark";

  return (
    <>
      {showEarlyExitConfirm && me && (
        <div className="city-rules-backdrop" role="dialog" aria-modal="true" aria-label="確認提前退出魔王戰">
          <div className="glass-panel city-rules-modal boss-exit-confirm">
            <div className="board-header">
              <h2>🏃 確認提前退出討伐？</h2>
              <button
                type="button"
                className="btn btn-icon"
                onClick={() => setShowEarlyExitConfirm(false)}
                aria-label="取消"
              >
                <X size={16} />
              </button>
            </div>
            <p>
              目前傷害 <strong>{me.damage_dealt.toLocaleString()} HP</strong>，
              可獲得約 <strong>{Math.max(0, Math.round(me.damage_dealt * 0.07))} 系統積分</strong> 與 3 張普通轉盤。
            </p>
            <p className="muted">退出後本場將立即結算，無法再領取擊敗魔王大獎。</p>
            <div className="city-dock-submit-row">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowEarlyExitConfirm(false)}
              >
                繼續討伐
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() => void confirmEarlyExit()}
              >
                {busy ? "結算中..." : "確認退出結算"}
              </button>
            </div>
          </div>
        </div>
      )}
      <section
        ref={stageRef}
        className={`game-section page-enter world-boss-shell boss-element-${bossElement} boss-phase-${bossPhase} ${counterQ ? "is-boss-strike-alert" : ""} ${
          bossAttackFx ? "is-taking-boss-hit" : ""
        }`}
      >
      {/* Dramatic Boss Attack Full Overlay Animation when failing a Counter Q */}
      {bossAttackFx && (
        <div className="boss-strike-fx-overlay" role="alert">
          <div className="boss-strike-slash-svg" aria-hidden="true" />
          <div className="boss-strike-card">
            <img src={bossImage} alt={`${raid?.boss_name || "魔王"} Strike`} className="boss-strike-zoom-img" />
            <div className="boss-strike-text">
              <Skull size={34} />
              <strong>DARK CLEAVE!! -{bossAttackFx.livesLost} 條命</strong>
            </div>
          </div>
        </div>
      )}

      {/* Red Pulsing Top Strip Alert when Boss Counter Question is active */}
      {counterQ && (
        <div className="boss-red-top-alert" role="alert">
          <AlertTriangle size={18} />
          <span>⚠️ 暗夜魔王 5 分鐘反擊發動！請立即回答紅色警示框中的閃避題，答對即可躲過攻擊！</span>
        </div>
      )}

      {/* Hero Header */}
      <div className="section-hero hero-worldboss glass-panel">
        <div className="hero-copy">
          <span className="eyebrow">
            NIGHT RAID CO-OP · 每日 19:00 限時 60 分鐘團體討伐戰
          </span>
          <h1>👹 {raid?.boss_name || "暗夜魔角・坎卜斯 (Krampus)"}</h1>
          <p>
            每晚 <strong>19:00（台灣時間）</strong> 準時現身共戰 <strong>60 分鐘</strong>，擁有全服共用{" "}
            <strong>30,000 HP</strong>！答題越快傷害越高（<strong>1～50 傷</strong>）；答錯扣 1 命，每人每日{" "}
            <strong>15 條命</strong>。每 5 分鐘魔王會發動反擊突襲！
          </p>
        </div>

        <div className="hero-metrics-grid">
          <div className="metric-box">
            <span>{isSummoning ? "召喚儀式倒數" : isOpen ? "本場討伐倒數" : "每日 19:00 倒數"}</span>
            <strong className={isDefeated ? "highlight-green" : isSummoning || isOpen ? "highlight-red" : ""}>
              {isDefeated
                ? "已成功擊敗！"
                : isSummoning
                ? `降臨倒數 ${formatClockCountdown(msUntilOpen)}`
                : isOpen
                ? `剩餘 ${formatClockCountdown(msUntilClose)}`
                : `開戰倒數 ${formatClockCountdown(msUntilDailyOpen)}`}
            </strong>
          </div>
          <div className="metric-box">
            <span>在線共戰勇者</span>
            <strong className="highlight-amber">
              <Users size={15} style={{ verticalAlign: "-2px", marginRight: 4 }} />
              {onlineCount} 人在線
            </strong>
          </div>
          <div className="metric-box">
            <span>擊敗全服獎勵</span>
            <strong>+1000 分 + 5 徽章轉盤</strong>
          </div>
          <div className="metric-box">
            <span>未過關／提前退出</span>
            <strong>傷害×0.07 分 + 3 普通轉盤</strong>
          </div>
        </div>
      </div>

      {/* Raid Switcher + World Boss Shop Tactical Item Bar */}
      <div className="glass-panel raid-tactical-bar">
        {availableRaids.length > 0 && (
          <div className="raid-switcher-row">
            <span className="raid-switcher-label">場次切換：</span>
            {availableRaids.map((r) => (
              <button
                key={r.raid_key}
                type="button"
                className={`shop-filter-pill ${raid?.raid_key === r.raid_key ? "active" : ""}`}
                onClick={() => {
                  setSelectedRaidKey(r.raid_key);
                  void syncRaidState(false, r.raid_key);
                }}
              >
                {r.raid_kind === "summoned"
                  ? `🕯️ 召喚場（${r.summoned_by_name || "同學"}）`
                  : "👹 每日 19:00 場"}
                {" · "}
                {r.status === "summoning"
                  ? "倒數召喚中"
                  : r.status === "defeated"
                    ? "已擊破"
                    : r.status === "escaped"
                      ? "已結束"
                      : `${r.current_hp.toLocaleString()} HP`}
              </button>
            ))}
          </div>
        )}

        <div className="raid-items-toolbar">
          <div className="raid-item-group">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy || inventoryCounts.revive <= 0 || !isOpen || isDefeated || !me || (me.lives_remaining > 0 && me.shield_active) || me.exited_early}
              onClick={() => void handleUseBossItem("world_boss_revive")}
            >
              <Shield size={14} />
              {me && me.lives_remaining <= 0 ? "免死金牌復活 +5 命" : "開啟免死金牌護盾"}（{inventoryCounts.revive}）
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy || inventoryCounts.maxDmg <= 0 || !isOpen || isDefeated || !me || me.lives_remaining <= 0 || me.max_damage_active || me.exited_early}
              onClick={() => void handleUseBossItem("world_boss_max_dmg")}
            >
              <Zap size={14} />
              {me?.max_damage_active ? "⚡ 最大傷害已就緒" : `最大傷害 50 HP（${inventoryCounts.maxDmg}）`}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy || inventoryCounts.combo <= 0 || !isOpen || isDefeated || !me || me.lives_remaining <= 0 || me.exited_early}
              onClick={() => void handleUseBossItem("boss_combo_charge")}
            >
              <Sparkles size={14} />
              連擊充能晶 +2（{inventoryCounts.combo}）
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || inventoryCounts.summon <= 0}
              onClick={() => void handleSummonBoss()}
            >
              🕯️ 無限時召喚魔王（{inventoryCounts.summon}）
            </button>
            {onSelectTab && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onSelectTab("shop")}
              >
                <ShoppingBag size={14} />
                遊戲商店買道具
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Dedicated Summoning 1-Min Countdown Panel */}
      {isSummoning && (
        <div className="glass-panel raid-summoning-banner" role="status">
          <div className="summoning-copy">
            <strong>🕯️ 暗夜魔王無限時召喚儀式進行中！（發起人：{raid?.summoned_by_name || "勇者"}）</strong>
            <p>
              1 分鐘倒數結束後將開啟 <strong>60 分鐘</strong> 全服協力討伐戰！本特別場與每日 19:00 常駐場分開計算，不影響今晚 19:00 原定魔王！
            </p>
          </div>
          <div className="summoning-clock-box">
            <small>距離召喚完成開戰</small>
            <strong>{formatClockCountdown(msUntilOpen)}</strong>
          </div>
        </div>
      )}

      {error && (
        <div className="alert-banner alert-error" role="alert">
          {error}
        </div>
      )}

      {raid?.latest_settlement && (
        <div className="glass-panel raid-settlement-banner">
          <Sparkles size={22} />
          <div>
            <strong>
              {raid.latest_settlement.mode === "victory"
                ? `🎉 ${raid.latest_settlement.boss_date} 魔王討伐勝利結算完成！`
                : `📜 ${raid.latest_settlement.boss_date} 討伐結算獎勵已發放！`}
            </strong>
            <p>
              獲得 <strong>+{raid.latest_settlement.points} 系統積分</strong> 與{" "}
              {raid.latest_settlement.badge_spins > 0
                ? `${raid.latest_settlement.badge_spins} 次有徽章轉盤`
                : `${raid.latest_settlement.normal_spins} 張普通轉盤`}
              （已同步至幸運轉盤與主站排行榜）
            </p>
          </div>
        </div>
      )}

      <div className="raid-main-grid">
        {/* Left/Center: Boss Visual, HP Bar, Question Bank Picker & Combat Box */}
        <div className="raid-arena-col">
          <div className={`glass-panel boss-stage-card ${playerHitFx ? "is-boss-damaged" : ""}`}>
            <div className="boss-visual-header">
              <div
                className={`boss-portrait-frame ${isSummoning ? "is-summoning" : ""} ${attackQ ? "is-attacking-ready" : ""} ${counterQ ? "is-counter-ready" : ""}`}
                aria-label={`${raid?.boss_name || "每日魔王"} 動態魔王角色`}
              >
                <img
                  src={bossImage}
                  alt={raid?.boss_name || "每日魔王"}
                  className={`boss-portrait-img ${isDefeated ? "is-defeated" : "is-breathing"}`}
                />
                <span className="boss-energy-ring ring-one" aria-hidden="true" />
                <span className="boss-energy-ring ring-two" aria-hidden="true" />
                <span className="boss-eye-glow eye-left" aria-hidden="true" />
                <span className="boss-eye-glow eye-right" aria-hidden="true" />
                <span className="boss-summon-beam" aria-hidden="true" />
                <span className="boss-particles" aria-hidden="true">
                  <i /><i /><i /><i /><i /><i />
                </span>
                {playerHitFx && (
                  <span key={Date.now()} className="boss-floating-dmg">
                    -{playerHitFx.damage} HP!
                  </span>
                )}
                <div className="boss-portrait-vignette" />
                <span className="boss-name-ribbon">
                  {raid?.boss_name || "每日魔王"}
                </span>
                <span className="boss-schedule-badge">
                  <Clock size={13} />
                  {isSummoning
                    ? `召喚倒數 ${formatClockCountdown(msUntilOpen)}`
                    : isOpen
                      ? `剩餘 ${formatClockCountdown(msUntilClose)}`
                      : `距離 19:00 ${formatClockCountdown(msUntilDailyOpen)}`}
                </span>
              </div>

              <div className="boss-hud-col">
                <div className="boss-hp-headline">
                  <div>
                    <small>
                      {raid?.raid_kind === "summoned"
                        ? `SUMMONED WORLD BOSS HP · 召喚場 (${raid.summoned_by_name || "勇者"})`
                        : "SHARED WORLD BOSS HP · 每日 19:00 場"}
                    </small>
                    <h2>
                      {currentHp.toLocaleString()} / {maxHp.toLocaleString()} HP
                    </h2>
                  </div>
                  <div className="boss-countdown-pills">
                    <span className="boss-hp-pct">{hpPct.toFixed(1)}%</span>
                    <span className={`boss-phase-badge phase-${bossPhase}`}>
                      {bossPhase === "rage" ? "🔥 魔王狂暴" : bossPhase === "warning" ? "⚠️ 魔王警戒" : "🛡️ 魔王穩定"}
                    </span>
                    {isOpen && !isDefeated && (
                      <span className="boss-timer-pill">
                        <Clock size={14} />
                        {formatClockCountdown(msUntilClose)}
                      </span>
                    )}
                    {isSummoning && (
                      <span className="boss-timer-pill is-summoning">
                        🕯️ {formatClockCountdown(msUntilOpen)}
                      </span>
                    )}
                  </div>
                </div>

                <div className="boss-hp-bar-track" aria-label="世界魔王血量">
                  <div className="boss-hp-bar-fill" style={{ width: `${hpPct}%` }} />
                </div>

                {me ? (
                  <div className="raid-player-vitals">
                    <div className="vitals-hearts-row" title={`剩餘 ${me.lives_remaining} / 15 條命`}>
                      <span className="vitals-label">
                        <Heart size={15} /> 我的生命（{me.lives_remaining} / 15）：
                      </span>
                      <div className="hearts-pip-grid">
                        {Array.from({ length: 15 }, (_, idx) => (
                          <span
                            key={idx}
                            className={`heart-pip ${idx < me.lives_remaining ? "is-alive" : "is-lost"}`}
                          >
                            {idx < me.lives_remaining ? "❤️" : "🖤"}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="vitals-metrics-strip">
                      <span className="buff-pill is-combo">
                        🔥 連擊 {me.combo_streak ?? 0} ×（最佳 {me.best_combo ?? 0}）
                      </span>
                      <span className="buff-pill is-rage">
                        ⚡ 暴走能量 {me.rage_charges ?? 0} / 3
                      </span>
                      <span>
                        <Swords size={14} /> 累積傷害：<strong>{me.damage_dealt}</strong>（預估退出分：{" "}
                        {Math.round(me.damage_dealt * 0.07)}）
                      </span>
                      <span>
                        <Shield size={14} /> 已閃避：{me.dodged_count} 次
                      </span>
                      <span>
                        <Flame size={14} /> 魔王下波反擊：<strong>{formatClockCountdown(nextStrikeMs)}</strong>
                      </span>
                      {me.shield_active && (
                        <span className="buff-pill is-shield">🛡️ 免死金牌護盾保護中</span>
                      )}
                      {me.max_damage_active && (
                        <span className="buff-pill is-maxdmg">⚡ 下擊必出滿額 50 HP</span>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="raid-join-hint">
                    <p>
                      {isOpen && !isDefeated
                        ? "暗夜魔王正在城門咆哮！立即點擊下方按鈕參戰，與線上同學一起消滅 30,000 HP！"
                        : "每日晚上 19:00 準時開門討伐 60 分鐘；現在可先在下方自訂你的專屬攻擊複習題庫！"}
                    </p>
                  </div>
                )}

                <div className="raid-primary-actions">
                  {isDefeated ? (
                    <div className="raid-victory-pill">
                      <Crown size={18} />
                      本場暗夜魔王已被勇者們成功討伐！(+1000 積分 & 5 次徽章轉盤)
                    </div>
                  ) : isSummoning ? (
                    <div className="raid-closed-pill">
                      <Clock size={17} />
                      召喚倒數中！還有 <strong>{formatClockCountdown(msUntilOpen)}</strong> 正式開戰（共 1 小時）
                    </div>
                  ) : !isOpen ? (
                    <div className="raid-closed-pill">
                      <Clock size={17} />
                      距離今晚／下次 19:00 開戰還有 <strong>{formatClockCountdown(msUntilDailyOpen)}</strong>
                    </div>
                  ) : me?.exited_early ? (
                    <div className="raid-closed-pill">
                      已領取今日提前退出結算（+{me.reward_points} 積分 ＋ {me.reward_normal_spins} 普通轉盤）
                    </div>
                  ) : !me ? (
                    <button
                      type="button"
                      className="btn btn-primary btn-ready-pulse"
                      onClick={handleJoin}
                      disabled={busy}
                    >
                      <Swords size={17} />
                      立即加入暗夜討伐戰（15 條命）
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary btn-ready-pulse"
                        onClick={handleStartAttack}
                        disabled={busy || me.lives_remaining <= 0 || Boolean(attackQ) || Boolean(counterQ)}
                      >
                        <Swords size={17} />
                        {counterQ
                          ? "請先解決上方紅色魔王反擊警報！"
                          : attackQ
                          ? "下方攻擊題作答中..."
                          : me.lives_remaining <= 0
                          ? "今日生命已歸零"
                          : "點擊怪獸發動攻擊！⚔️"}
                      </button>

                      {!me.settled && (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={handleEarlyExit}
                          disabled={busy}
                        >
                          <DoorOpen size={16} />
                          提前退出領結算
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>

            {lastOutcomeBanner && (
              <div className={`alert-banner alert-${lastOutcomeBanner.tone}`} role="status">
                {lastOutcomeBanner.text}
              </div>
            )}

            {/* BOSS 5-MIN COUNTER ATTACK RED ALERT MODAL/PANEL */}
            {counterQ && (
              <form
                className="boss-counter-alert-box"
                onSubmit={handleSubmitCounterAnswer}
                aria-label="怪獸攻擊閃避紅色警示框"
              >
                <div className="counter-alert-banner">
                  <div className="counter-alert-title">
                    <AlertTriangle size={22} />
                    <div>
                      <strong>🚨 紅色警報！暗夜魔王正在蓄力攻擊！</strong>
                      <p>答對下方「怪獸攻擊題」即可完美閃避；答錯將觸發魔王斬擊動畫並扣除 1～3 條命！</p>
                    </div>
                  </div>
                  <span className="counter-danger-tag">DANGER · 1～3 LIVES</span>
                </div>

                <div className={`battle-prompt scale-${fontScale}`}>
                  <span className="mine-q-tag">👹 怪獸攻擊題</span>
                  <div style={{ marginTop: 8 }}>{counterQ.prompt}</div>
                </div>

                {counterQ.question_type === "sentence_reorder" ? (
                  <SentenceBuilderWidget
                    tokens={counterQ.options || []}
                    value={counterAnswer}
                    onChange={setCounterAnswer}
                    disabled={busy}
                    variant="mine"
                  />
                ) : (
                  <div className={`battle-options-grid scale-${fontScale}`}>
                    {counterQ.options.map((opt, idx) => {
                      const picked = counterAnswer === opt;
                      return (
                        <button
                          key={opt}
                          type="button"
                          className={`mine-option-btn ${picked ? "is-selected" : ""}`}
                          onClick={() => {
                            playSfx("select");
                            setCounterAnswer(opt);
                          }}
                        >
                          <span className="mine-opt-keycap">{String.fromCharCode(65 + idx)}</span>
                          <span className="mine-opt-label">{opt}</span>
                          {picked && <CheckCircle2 size={16} />}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="raid-submit-row">
                  <button
                    type="submit"
                    className="btn btn-danger-pulse"
                    disabled={busy || !counterAnswer.trim()}
                  >
                    <Shield size={16} />
                    {busy ? "判定閃避中..." : "確認送出以閃避魔王攻擊！🛡️"}
                  </button>
                </div>
              </form>
            )}

            {/* NORMAL ATTACK QUESTION WORKSPACE (Only shown when no counterQ is blocking) */}
            {attackQ && !counterQ && (
              <form className="raid-attack-box" onSubmit={handleSubmitAttackAnswer}>
                <div className="raid-attack-head">
                  <div className="raid-speed-meter">
                    <Zap size={16} />
                    <span>
                      作答時間：<strong>{(questionElapsedMs / 1000).toFixed(1)}s</strong> · 目前命中傷害預估：{" "}
                      <strong className="highlight-amber">{estimatedDmg} HP</strong>（最高 50）
                    </span>
                  </div>
                  <div className="font-size-pills">
                    {(["sm", "md", "lg"] as const).map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        className={`chip-btn ${fontScale === sz ? "active" : ""}`}
                        onClick={() => setFontScale(sz)}
                      >
                        {sz === "sm" ? "小" : sz === "md" ? "中" : "大"}
                      </button>
                    ))}
                  </div>
                </div>

                <div className={`battle-prompt scale-${fontScale}`}>
                  <span className="meta-pill" style={{ marginBottom: 8 }}>
                    {attackQ.category} · {attackQ.difficulty}
                  </span>
                  <div>{attackQ.prompt}</div>
                </div>

                {attackQ.question_type === "sentence_reorder" ? (
                  <div className={`scale-${fontScale}`}>
                    <SentenceBuilderWidget
                      tokens={attackQ.options || []}
                      value={selectedAnswer}
                      onChange={setSelectedAnswer}
                      disabled={busy}
                      variant="battle"
                    />
                  </div>
                ) : (
                  <div className={`battle-options-grid scale-${fontScale}`}>
                    {attackQ.options.map((opt, idx) => {
                      const picked = selectedAnswer === opt;
                      return (
                        <label
                          key={`${attackQ.id}-${idx}`}
                          className={`option-tile ${picked ? "is-selected" : ""}`}
                        >
                          <input
                            type="radio"
                            name="raid-attack-answer"
                            value={opt}
                            checked={picked}
                            onChange={() => {
                              playSfx("select");
                              setSelectedAnswer(opt);
                            }}
                          />
                          <span className="option-letter">{String.fromCharCode(65 + idx)}</span>
                          <span className="option-text">{opt}</span>
                          {picked && <CheckCircle2 size={17} className="option-check-icon" />}
                        </label>
                      );
                    })}
                  </div>
                )}

                <div className="raid-submit-row">
                  <button
                    type="submit"
                    className={`btn btn-primary ${selectedAnswer.trim() ? "btn-ready-pulse" : ""}`}
                    disabled={busy || !selectedAnswer.trim()}
                  >
                    <Swords size={16} />
                    {busy ? "揮砍計算傷害中..." : "送出攻擊扣魔王血量！⚔️"}
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Student Custom Question Bank Selector for World Boss */}
          <div className="glass-panel raid-pref-card">
            <QuestionSourcePicker
              target="raid"
              title="📚 自訂魔王討伐題庫範圍"
              description="選擇你想練習的題庫與單元範圍，你發動攻擊與閃避反擊時皆會優先從此範圍抽題！"
              banks={data.question_banks || []}
              pref={data.raid_question_pref}
              onSaved={onSyncNeeded}
            />
          </div>
        </div>

        {/* Right Sidebar: Live Online Players & Combat Feed */}
        <aside className="raid-sidebar-col">
          <div className="glass-panel raid-roster-card">
            <div className="card-heading">
              <Users size={19} />
              <div>
                <h2>在線共戰玩家（{onlineCount} 人上線）</h2>
                <p>同心協力在 60 分鐘內打倒 30,000 HP 魔王！</p>
              </div>
            </div>

            {(raid?.online_players || []).length === 0 ? (
              <p className="muted-copy">目前尚未有勇者進場，今晚 19:00 搶當第一位參戰者！</p>
            ) : (
              <ul className="raid-player-list">
                {(raid?.online_players || []).map((p) => (
                  <li
                    key={p.student_id}
                    className={`raid-player-item ${p.student_id === user.id ? "is-me" : ""}`}
                  >
                    <div className="raid-player-ident">
                      <LevelAvatar score={p.system_score} size="xs" />
                      <div>
                        <strong>
                          {p.display_name}
                          {p.student_id === user.id ? "（我）" : ""}
                        </strong>
                        <small>
                          <span className={`online-dot ${p.is_online ? "is-on" : ""}`} />
                          {p.is_online ? "在線討伐中" : "離線"} · ❤️ {p.lives_remaining}/15
                        </small>
                      </div>
                    </div>
                    <span className="raid-player-dmg">{p.damage_dealt.toLocaleString()} 傷</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="glass-panel raid-feed-card">
            <div className="card-heading">
              <Disc3 size={19} />
              <div>
                <h2>即時共戰戰報</h2>
                <p>所有人對魔王的傷害與閃避實況</p>
              </div>
            </div>
            {(raid?.recent_logs || []).length === 0 ? (
              <p className="muted-copy">尚無戰鬥紀錄。</p>
            ) : (
              <ul className="raid-log-list">
                {(raid?.recent_logs || []).map((log) => (
                  <li key={log.id} className={`raid-log-row kind-${log.action_kind}`}>
                    {log.action_kind === "hit" && (
                      <>
                        ⚔️ <strong>{log.display_name}</strong> 命中魔王造成 <b>-{log.damage} HP</b>
                      </>
                    )}
                    {log.action_kind === "max_hit" && (
                      <>
                        ⚡ <strong>{log.display_name}</strong> 發動最大傷害強化打出 <b>-{log.damage} HP</b>！
                      </>
                    )}
                    {log.action_kind === "defeat" && (
                      <>
                        👑 <strong>{log.display_name}</strong> 給予致命一擊（-{log.damage} HP）擊敗魔王！
                      </>
                    )}
                    {log.action_kind === "summon" && (
                      <>
                        🕯️ <strong>{log.display_name}</strong> 使用無限時召喚卷，發起 1 分鐘魔王召喚儀式！
                      </>
                    )}
                    {log.action_kind === "revive" && (
                      <>
                        🛡️ <strong>{log.display_name}</strong> 發動免死金牌原地復活 5 條命！
                      </>
                    )}
                    {log.action_kind === "shield_on" && (
                      <>
                        🛡️ <strong>{log.display_name}</strong> 裝備了免死金牌護盾！
                      </>
                    )}
                    {log.action_kind === "max_dmg_on" && (
                      <>
                        ⚡ <strong>{log.display_name}</strong> 啟動了最大傷害強化！
                      </>
                    )}
                    {log.action_kind === "shield_block" && (
                      <>
                        🛡️ <strong>{log.display_name}</strong> 的免死金牌護盾擋下了致命扣命！
                      </>
                    )}
                    {log.action_kind === "miss" && (
                      <>
                        💔 <strong>{log.display_name}</strong> 答錯扣 {log.lives_lost} 條命
                      </>
                    )}
                    {log.action_kind === "dodge" && (
                      <>
                        🛡️ <strong>{log.display_name}</strong> 成功閃避了魔王反擊！
                      </>
                    )}
                    {log.action_kind === "boss_strike" && (
                      <>
                        <HeartCrack size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                        魔王猛擊 <strong>{log.display_name}</strong> 造成 -{log.lives_lost} 條命！
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </div>
      </section>
    </>
  );
};
