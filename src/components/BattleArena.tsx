import React, { useEffect, useMemo, useRef, useState } from "react";
import confetti from "canvas-confetti";
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  Clock,
  Crown,
  Flame,
  Gauge,
  Keyboard,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Swords,
  Ticket,
  Trophy,
  Users,
  XCircle,
  Zap,
} from "lucide-react";
import { apiRequest } from "../api";
import type {
  BattleBossProfile,
  BattleRoomState,
  BossRoundReveal,
  GameBootstrapData,
  GameUser,
  OpenBattleRoom,
} from "../types";
import { playSfx } from "../utils/arcadeFx";

interface BattleArenaProps {
  user: GameUser;
  data: GameBootstrapData;
  onSyncNeeded: () => Promise<void> | void;
}

const MODE_LABELS: Record<string, string> = {
  en_to_zh: "英文單字 → 中文意思",
  zh_to_en: "中文意思 → 英文單字",
  question_bank: "題庫選擇題",
};

const DEFAULT_ROUND_SECONDS = 20;

const FALLBACK_BOSSES: BattleBossProfile[] = [
  {
    id: "rookie_beeps",
    level: 1,
    name: "Beeps",
    title: "LV.1 機械練習員",
    emoji: "🤖",
    description: "剛啟動的新手陪練機，正確率 65%，出招溫和適合熱身練習。",
    accuracy: 0.65,
    min_ms: 4800,
    max_ms: 8500,
    win_game_points: 40,
    win_shop_points: 10,
    lose_game_points: 15,
    free_wheel_daily: false,
    accent: "#10b981",
  },
  {
    id: "knight_vex",
    level: 2,
    name: "Vex",
    title: "LV.2 銀翼文法騎士",
    emoji: "🛡️",
    description: "中階守護騎士，正確率 78%，穩健作答考驗你的基礎實力。",
    accuracy: 0.78,
    min_ms: 3000,
    max_ms: 6200,
    win_game_points: 70,
    win_shop_points: 20,
    lose_game_points: 20,
    free_wheel_daily: false,
    accent: "#0ea5e9",
  },
  {
    id: "lord_pyro",
    level: 3,
    name: "Pyro",
    title: "LV.3 烈焰詞彙領主",
    emoji: "🔥",
    description: "高階菁英領主，正確率 88%、2～4 秒閃電反應，考驗詞彙直覺！",
    accuracy: 0.88,
    min_ms: 1900,
    max_ms: 4300,
    win_game_points: 110,
    win_shop_points: 35,
    lose_game_points: 25,
    free_wheel_daily: false,
    accent: "#f59e0b",
  },
  {
    id: "emperor_omega",
    level: 4,
    name: "Omega",
    title: "LV.4 虛空幻影大帝",
    emoji: "👑",
    description: "傳說級終極大魔王！95% 極高命中率 + 1～2.8 秒極速神反應；每日首勝額外賞賜 1 次免費轉盤！",
    accuracy: 0.95,
    min_ms: 1100,
    max_ms: 2800,
    win_game_points: 160,
    win_shop_points: 60,
    lose_game_points: 35,
    free_wheel_daily: true,
    accent: "#a855f7",
  },
];

function formatSec(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(2)}s`;
}

export const BattleArena: React.FC<BattleArenaProps> = ({
  user,
  data,
  onSyncNeeded,
}) => {
  const [selectedMode, setSelectedMode] = useState<string>("en_to_zh");
  const [fontScale, setFontScale] = useState<"sm" | "md" | "lg">("md");
  const [activeRoom, setActiveRoom] = useState<BattleRoomState | null>(null);
  const [bossRevealState, setBossRevealState] = useState<{
    reveal: BossRoundReveal;
    nextRoom: BattleRoomState;
  } | null>(null);
  const [openRooms, setOpenRooms] = useState<OpenBattleRoom[]>(
    data.open_battles || []
  );
  const [selectedOption, setSelectedOption] = useState<string>("");
  const [optimisticAnswer, setOptimisticAnswer] = useState<{
    text: string;
    elapsedMs: number;
  } | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(DEFAULT_ROUND_SECONDS);
  const [busy, setBusy] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{
    text: string;
    tone: "success" | "error" | "info";
  } | null>(null);

  const deadlineRef = useRef<number>(Date.now() + DEFAULT_ROUND_SECONDS * 1000);
  const questionShownAtRef = useRef<number>(performance.now());
  const celebratedRoomKeyRef = useRef<string | null>(null);
  const lastUrgentSecondRef = useRef<number>(-1);

  const bosses = useMemo(
    () => (data.bosses && data.bosses.length ? data.bosses : FALLBACK_BOSSES),
    [data.bosses]
  );

  useEffect(() => {
    setOpenRooms(data.open_battles || []);
  }, [data.open_battles]);

  const currentPvpSummary = useMemo(
    () =>
      data.battles.find((b) => b.status === "active") ||
      data.battles.find((b) => b.status === "waiting") ||
      null,
    [data.battles]
  );

  const hasPassCard = useMemo(
    () =>
      (data.purchases || []).some(
        (p) => p.product_key === "battle_pass" && p.status === "inventory"
      ),
    [data.purchases]
  );

  const completedCount = useMemo(
    () => data.battles.filter((b) => b.status === "completed").length,
    [data.battles]
  );

  const syncCountdownFromRoom = (room: BattleRoomState) => {
    const ms = Math.max(0, room.remaining_ms ?? DEFAULT_ROUND_SECONDS * 1000);
    deadlineRef.current = Date.now() + ms;
    setSecondsLeft(Math.max(0, Math.ceil(ms / 1000)));
  };

  const maybeCelebrateWin = async (room: BattleRoomState) => {
    const roomKey = `${room.is_boss ? "boss" : "pvp"}-${room.id}`;
    if (
      room.status === "completed" &&
      room.winner_id === user.id &&
      celebratedRoomKeyRef.current !== roomKey
    ) {
      celebratedRoomKeyRef.current = roomKey;
      playSfx("success");
      confetti({ particleCount: 95, spread: 75, origin: { y: 0.6 } });
      await onSyncNeeded();
    } else if (room.status === "completed") {
      await onSyncNeeded();
    }
  };

  const loadPvpRoom = async (roomId: number, silent = false) => {
    try {
      const room = await apiRequest<BattleRoomState>(`/api/battles/${roomId}`);
      setActiveRoom(room);
      syncCountdownFromRoom(room);
      await maybeCelebrateWin(room);
    } catch (err: any) {
      if (!silent) {
        setStatusMessage({
          text: err?.message || "無法讀取對戰房間狀態",
          tone: "error",
        });
      }
    }
  };

  // Restore any active PvP or Boss match on initial bootstrap
  useEffect(() => {
    if (activeRoom) return;
    if (currentPvpSummary) {
      void loadPvpRoom(currentPvpSummary.id, true);
    } else if (data.active_boss_battle && data.active_boss_battle.status === "active") {
      setActiveRoom(data.active_boss_battle);
      syncCountdownFromRoom(data.active_boss_battle);
    }
  }, [currentPvpSummary?.id, data.active_boss_battle?.id]);

  // Reset question timer right when a new question renders cleanly
  useEffect(() => {
    setSelectedOption("");
    setOptimisticAnswer(null);
    lastUrgentSecondRef.current = -1;
    if (
      activeRoom &&
      activeRoom.status === "active" &&
      !activeRoom.own_answer &&
      !bossRevealState
    ) {
      questionShownAtRef.current = performance.now();
      if (activeRoom.is_boss) {
        const timeoutMs = activeRoom.round_timeout_ms || DEFAULT_ROUND_SECONDS * 1000;
        deadlineRef.current = Date.now() + timeoutMs;
        setSecondsLeft(Math.ceil(timeoutMs / 1000));
      }
    }
  }, [
    activeRoom?.id,
    activeRoom?.is_boss,
    activeRoom?.current_question,
    activeRoom?.question?.prompt,
    Boolean(bossRevealState),
  ]);

  // Lightweight lobby open-rooms auto-refresh (doesn't touch heavy grid/city data)
  useEffect(() => {
    if (activeRoom) return;
    const lobbyTimer = window.setInterval(async () => {
      try {
        const res = await apiRequest<{ open_battles: OpenBattleRoom[] }>(
          "/api/battles/open"
        );
        if (Array.isArray(res.open_battles)) {
          setOpenRooms(res.open_battles);
        }
      } catch {
        // Silent lobby refresh failure
      }
    }, 3500);
    return () => window.clearInterval(lobbyTimer);
  }, [activeRoom]);

  // Smart PvP polling & local 60fps-style countdown
  useEffect(() => {
    if (!activeRoom) return;
    if (activeRoom.status === "completed" || activeRoom.status === "cancelled") {
      return;
    }

    const tickTimer = window.setInterval(() => {
      if (bossRevealState) return;
      const left = Math.max(0, Math.ceil((deadlineRef.current - Date.now()) / 1000));
      setSecondsLeft(left);
      if (
        left > 0 &&
        left <= 5 &&
        !activeRoom.own_answer &&
        !optimisticAnswer &&
        activeRoom.status === "active" &&
        lastUrgentSecondRef.current !== left
      ) {
        lastUrgentSecondRef.current = left;
        playSfx("urgentTick");
      }
      // In Boss battle, if local 20s timer hits 0, auto-submit a miss immediately
      if (
        activeRoom.is_boss &&
        left === 0 &&
        !busy &&
        activeRoom.question &&
        !activeRoom.own_answer
      ) {
        const fallbackOpt = activeRoom.question.options[0];
        if (fallbackOpt) {
          void submitChoice(fallbackOpt, activeRoom.round_timeout_ms || 20000);
        }
      }
    }, 200);

    if (activeRoom.is_boss) {
      return () => window.clearInterval(tickTimer);
    }

    // For PvP: if in reveal phase, wake precisely when reveal_until ends (+45ms) instead of slow polling!
    let revealWakeTimer: number | null = null;
    if (activeRoom.phase === "reveal" && (activeRoom.reveal_remaining_ms ?? 0) > 0) {
      const waitMs = Math.min(3500, Math.max(150, (activeRoom.reveal_remaining_ms ?? 2400) + 45));
      revealWakeTimer = window.setTimeout(() => {
        void loadPvpRoom(activeRoom.id, true);
      }, waitMs);
    }

    // Standard lightweight non-locking poll while waiting for opponent or waiting in room
    const pollIntervalMs = activeRoom.phase === "reveal" ? 1800 : 1000;
    const pollTimer = window.setInterval(() => {
      void loadPvpRoom(activeRoom.id, true);
    }, pollIntervalMs);

    return () => {
      window.clearInterval(tickTimer);
      window.clearInterval(pollTimer);
      if (revealWakeTimer !== null) window.clearTimeout(revealWakeTimer);
    };
  }, [
    activeRoom?.id,
    activeRoom?.is_boss,
    activeRoom?.status,
    activeRoom?.phase,
    activeRoom?.current_question,
    Boolean(activeRoom?.own_answer),
    Boolean(bossRevealState),
    busy,
  ]);

  // Boss reveal auto-advance after 1.8s (skip-able via button)
  useEffect(() => {
    if (!bossRevealState) return;
    const timer = window.setTimeout(() => {
      const next = bossRevealState.nextRoom;
      setBossRevealState(null);
      setActiveRoom(next);
      syncCountdownFromRoom(next);
      void maybeCelebrateWin(next);
    }, 1850);
    return () => window.clearTimeout(timer);
  }, [bossRevealState]);

  const advancePastBossReveal = () => {
    if (!bossRevealState) return;
    const next = bossRevealState.nextRoom;
    setBossRevealState(null);
    setActiveRoom(next);
    syncCountdownFromRoom(next);
    void maybeCelebrateWin(next);
  };

  const submitChoice = async (choiceText: string, overrideElapsedMs?: number) => {
    if (!activeRoom || !choiceText || busy || bossRevealState) return;
    const elapsedMs =
      overrideElapsedMs ??
      Math.max(100, Math.round(performance.now() - questionShownAtRef.current));
    setOptimisticAnswer({ text: choiceText, elapsedMs });
    setBusy(true);
    setStatusMessage(null);
    playSfx("select");

    try {
      const endpoint = activeRoom.is_boss
        ? `/api/battles/boss/${activeRoom.id}/answer`
        : `/api/battles/${activeRoom.id}/answer`;
      const updated = await apiRequest<BattleRoomState>(endpoint, {
        method: "POST",
        body: JSON.stringify({
          response: choiceText,
          question_index: activeRoom.current_question,
          client_elapsed_ms: elapsedMs,
        }),
      });

      if (activeRoom.is_boss && updated.last_round_reveal) {
        if (updated.last_round_reveal.round_winner === "me") {
          playSfx("success");
        }
        setBossRevealState({
          reveal: updated.last_round_reveal,
          nextRoom: updated,
        });
      } else {
        setActiveRoom(updated);
        syncCountdownFromRoom(updated);
        await maybeCelebrateWin(updated);
      }
    } catch (err: any) {
      setOptimisticAnswer(null);
      setStatusMessage({
        text: err?.message || "送出答案失敗",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  // Keyboard shortcuts (1-4 or A-D to select, Enter to submit or advance Boss reveal)
  useEffect(() => {
    if (bossRevealState) {
      const onRevealKey = (e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          advancePastBossReveal();
        }
      };
      window.addEventListener("keydown", onRevealKey);
      return () => window.removeEventListener("keydown", onRevealKey);
    }
    if (
      !activeRoom ||
      activeRoom.status !== "active" ||
      activeRoom.own_answer ||
      optimisticAnswer ||
      !activeRoom.question
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const opts = activeRoom.question?.options || [];
      const key = e.key.toLowerCase();
      let idx = -1;
      if (key >= "1" && key <= "4") idx = Number(key) - 1;
      else if (key === "a") idx = 0;
      else if (key === "b") idx = 1;
      else if (key === "c") idx = 2;
      else if (key === "d") idx = 3;
      if (idx >= 0 && opts[idx]) {
        e.preventDefault();
        playSfx("select");
        setSelectedOption(opts[idx]);
      } else if (key === "enter" && selectedOption && !busy) {
        e.preventDefault();
        void submitChoice(selectedOption);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeRoom, selectedOption, busy, optimisticAnswer, bossRevealState]);

  const handleStartBoss = async (bossId: string) => {
    setBusy(true);
    setStatusMessage(null);
    setBossRevealState(null);
    try {
      const room = await apiRequest<BattleRoomState>("/api/battles/boss", {
        method: "POST",
        body: JSON.stringify({ boss_id: bossId, mode: selectedMode }),
      });
      playSfx("select");
      setActiveRoom(room);
      syncCountdownFromRoom(room);
      questionShownAtRef.current = performance.now();
    } catch (err: any) {
      setStatusMessage({
        text: err?.message || "無法開啟機器人 Boss 對戰",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRoom = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setStatusMessage(null);
    try {
      const room = await apiRequest<BattleRoomState>("/api/battles", {
        method: "POST",
        body: JSON.stringify({ mode: selectedMode }),
      });
      setActiveRoom(room);
      syncCountdownFromRoom(room);
      await onSyncNeeded();
    } catch (err: any) {
      setStatusMessage({
        text: err?.message || "建立對戰房間失敗",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleJoinRoom = async (roomId: number) => {
    setBusy(true);
    setStatusMessage(null);
    try {
      const room = await apiRequest<BattleRoomState>(
        `/api/battles/${roomId}/join`,
        { method: "POST" }
      );
      setActiveRoom(room);
      syncCountdownFromRoom(room);
      questionShownAtRef.current = performance.now();
      await onSyncNeeded();
    } catch (err: any) {
      setStatusMessage({
        text: err?.message || "加入房間失敗",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitAnswer = async (event: React.FormEvent) => {
    event.preventDefault();
    await submitChoice(selectedOption);
  };

  const handleUsePass = async () => {
    if (!activeRoom || busy) return;
    setBusy(true);
    setStatusMessage(null);
    try {
      const endpoint = activeRoom.is_boss
        ? `/api/battles/boss/${activeRoom.id}/pass`
        : `/api/battles/${activeRoom.id}/pass`;
      const updated = await apiRequest<BattleRoomState>(endpoint, {
        method: "POST",
        body: JSON.stringify({
          question_index: activeRoom.current_question,
        }),
      });
      if (activeRoom.is_boss && updated.last_round_reveal) {
        setBossRevealState({
          reveal: updated.last_round_reveal,
          nextRoom: updated,
        });
      } else {
        setActiveRoom(updated);
        syncCountdownFromRoom(updated);
        await maybeCelebrateWin(updated);
      }
      setStatusMessage({ text: "已使用對戰 Pass 卡跳過本題！", tone: "info" });
      await onSyncNeeded();
    } catch (err: any) {
      setStatusMessage({
        text: err?.message || "無法使用 Pass 卡",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCancelRoom = async () => {
    if (!activeRoom) return;
    setBusy(true);
    setStatusMessage(null);
    try {
      const endpoint = activeRoom.is_boss
        ? `/api/battles/boss/${activeRoom.id}/forfeit`
        : `/api/battles/${activeRoom.id}/cancel`;
      await apiRequest(endpoint, { method: "POST" });
      setActiveRoom(null);
      setBossRevealState(null);
      setStatusMessage({
        text: activeRoom.is_boss ? "已退出 Boss 挑戰。" : "已取消對戰房間。",
        tone: "info",
      });
      await onSyncNeeded();
    } catch (err: any) {
      setStatusMessage({
        text: err?.message || "取消房間失敗",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const opponentName = activeRoom
    ? activeRoom.is_boss
      ? activeRoom.guest_name || "機器人 Boss"
      : activeRoom.host_id === user.id
      ? activeRoom.guest_name || "等待對手"
      : activeRoom.host_name || "對手"
    : "";

  const myWins = Number(activeRoom?.my_round_wins || 0);
  const oppWins = Number(activeRoom?.opponent_round_wins || 0);
  const roundTotalSeconds = Math.max(
    5,
    Math.round((activeRoom?.round_timeout_ms || DEFAULT_ROUND_SECONDS * 1000) / 1000)
  );
  const effectiveOwnAnswer =
    activeRoom?.own_answer ||
    (optimisticAnswer
      ? {
          student_id: user.id,
          response: optimisticAnswer.text,
          is_correct: true,
          elapsed_ms: optimisticAnswer.elapsedMs,
          pass_card_used: false,
        }
      : null);
  const isUrgent = Boolean(
    activeRoom?.status === "active" &&
      !effectiveOwnAnswer &&
      !bossRevealState &&
      secondsLeft <= 5 &&
      secondsLeft > 0
  );
  const timeProgress = Math.max(
    0,
    Math.min(100, Math.round((secondsLeft / roundTotalSeconds) * 100))
  );
  const pvpInProgress = Boolean(currentPvpSummary);

  return (
    <section className="game-section page-enter">
      <div className="section-hero hero-battle glass-panel">
        <div className="hero-copy">
          <span className="eyebrow">FAIR SYNC ARENA · BOT BOSS & LIVE PVP</span>
          <h1>⚔️ 英語極速對戰</h1>
          <p>
            可自由選擇 <strong>4 大難度機器人 Boss（0 秒開打免等）</strong> 或{" "}
            <strong>同學即時對戰</strong>！系統已改用「顯示端基準反應計時＋非鎖定高速同步」，徹底消除輪詢卡頓與網路時間差不公。
          </p>
        </div>

        <div className="hero-metrics-grid">
          <div className="metric-box">
            <span>共用遊戲積分</span>
            <strong>{data.wallet_balance}</strong>
          </div>
          <div className="metric-box">
            <span>累積完成對戰</span>
            <strong>{completedCount}</strong>
          </div>
          <div className="metric-box">
            <span>等待中真人房</span>
            <strong>{openRooms.length}</strong>
          </div>
          <div className="metric-box">
            <span>公平計時基準</span>
            <strong>顯示即計時</strong>
          </div>
        </div>
      </div>

      {statusMessage && (
        <div className={`alert-banner alert-${statusMessage.tone}`} role="status">
          {statusMessage.text}
        </div>
      )}

      {/* ACTIVE ROOM (PVP OR BOSS) */}
      {activeRoom && (
        <div
          className={`arena-card glass-panel ${isUrgent ? "is-urgent-frame" : ""} ${
            activeRoom.is_boss ? "is-boss-arena" : ""
          }`}
        >
          <div className="arena-card-header">
            <div className="arena-room-title">
              {activeRoom.is_boss ? <Bot size={20} /> : <Swords size={20} />}
              <h2>
                {activeRoom.is_boss
                  ? `Boss 挑戰 #${activeRoom.id}`
                  : `對戰房間 #${activeRoom.id}`}
              </h2>
              <span className="mode-chip">
                {MODE_LABELS[activeRoom.mode] || activeRoom.mode}
              </span>
              {!activeRoom.is_boss && (
                <span className="fair-sync-pill" title="已啟用公平反應時間同步">
                  <Gauge size={13} />
                  公平同步
                </span>
              )}
            </div>
            <div className="arena-header-btns">
              {!activeRoom.is_boss && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void loadPvpRoom(activeRoom.id)}
                >
                  <RefreshCw size={14} />
                  刷新房間
                </button>
              )}
              {activeRoom.is_boss && activeRoom.status === "active" && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleCancelRoom}
                  disabled={busy}
                >
                  <XCircle size={14} />
                  退出挑戰
                </button>
              )}
            </div>
          </div>

          <div className="battle-scoreboard">
            <div className={`fighter-box ${myWins > oppWins ? "is-leading" : ""}`}>
              <small>
                我方陣營{" "}
                {myWins > oppWins ? <Crown size={12} className="inline-crown" /> : null}
              </small>
              <span>{user.display_name || user.username}</span>
              <strong>{myWins}</strong>
            </div>
            <div className="vs-badge">VS</div>
            <div className={`fighter-box ${oppWins > myWins ? "is-leading" : ""}`}>
              <small>
                {activeRoom.is_boss ? "挑戰 Boss" : "真人對手"}{" "}
                {oppWins > myWins ? <Crown size={12} className="inline-crown" /> : null}
              </small>
              <span>{opponentName}</span>
              <strong>{oppWins}</strong>
            </div>
          </div>

          {activeRoom.status === "waiting" && (
            <div className="battle-waiting-state">
              <div className="radar-banner">
                <span className="pulse-dot" />
                <p>正在等待對手加入房間，一旦有人進入就會立刻開始第一題！</p>
              </div>
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleCancelRoom}
                disabled={busy}
              >
                <XCircle size={16} />
                取消等待並關閉房間
              </button>
            </div>
          )}

          {/* Boss Between-Round Quick Reveal Banner (zero server round-trip needed) */}
          {bossRevealState && (
            <div className="boss-reveal-stage">
              <div
                className={`round-reveal-banner tone-${bossRevealState.reveal.round_winner}`}
              >
                <div className="reveal-headline">
                  <strong>
                    {bossRevealState.reveal.round_winner === "me"
                      ? `🎉 第 ${bossRevealState.reveal.question_index + 1} 題你贏了！`
                      : bossRevealState.reveal.round_winner === "opponent"
                      ? `⚡ 第 ${bossRevealState.reveal.question_index + 1} 題由 Boss 搶下！`
                      : `🤝 第 ${bossRevealState.reveal.question_index + 1} 題平手！`}
                  </strong>
                  <span>正確答案：{bossRevealState.reveal.correct_answer}</span>
                </div>
                <div className="speed-duel-bar">
                  <span className="speed-chip">
                    你：{bossRevealState.reveal.own_answer.is_correct ? "✅" : "❌"}{" "}
                    {bossRevealState.reveal.own_answer.pass_card_used
                      ? "Pass"
                      : formatSec(bossRevealState.reveal.own_answer.elapsed_ms)}
                  </span>
                  <span className="speed-vs">vs</span>
                  <span className="speed-chip">
                    {opponentName}：
                    {bossRevealState.reveal.opponent_answer.is_correct ? "✅" : "❌"}{" "}
                    {formatSec(bossRevealState.reveal.opponent_answer.elapsed_ms)}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={advancePastBossReveal}
                >
                  {bossRevealState.nextRoom.status === "completed"
                    ? "查看最終戰果"
                    : "立即進入下一題"}
                  <ArrowRight size={15} />
                </button>
              </div>
            </div>
          )}

          {!bossRevealState &&
            activeRoom.status === "active" &&
            activeRoom.question && (
              <div className="battle-question-stage">
                <div className="round-progress-dots" aria-label="回合進度">
                  {Array.from({ length: 5 }, (_, i) => (
                    <span
                      key={i}
                      className={`round-dot ${
                        i < activeRoom.current_question
                          ? "is-done"
                          : i === activeRoom.current_question
                          ? "is-current"
                          : ""
                      }`}
                    >
                      Q{i + 1}
                    </span>
                  ))}
                </div>

                <div className="round-bar">
                  <span className="round-pill">
                    第 {activeRoom.current_question + 1} / 5 題
                  </span>
                  <div className="round-controls">
                    <span className="hotkey-hint">
                      <Keyboard size={13} />
                      按 1–4 或 A–D 選答，Enter 送出
                    </span>
                    <div className="font-size-pills" aria-label="題目字級">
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
                    <span className={`countdown-pill ${isUrgent ? "is-urgent" : ""}`}>
                      <Clock size={15} />
                      <strong>{secondsLeft}s</strong>
                    </span>
                  </div>
                </div>

                <div className="countdown-track" aria-hidden="true">
                  <div
                    className={`countdown-fill ${isUrgent ? "is-urgent" : ""}`}
                    style={{ width: `${timeProgress}%` }}
                  />
                </div>

                <div className={`battle-prompt scale-${fontScale}`}>
                  {activeRoom.question.prompt}
                </div>

                {activeRoom.phase === "reveal" &&
                  activeRoom.correct_answer &&
                  activeRoom.own_answer &&
                  activeRoom.opponent_answer && (
                    <div className="round-reveal-banner tone-pvp">
                      <div className="reveal-headline">
                        <strong>正確答案：{activeRoom.correct_answer}</strong>
                        <span>即將進入下一題...</span>
                      </div>
                      <div className="speed-duel-bar">
                        <span className="speed-chip">
                          你：{activeRoom.own_answer.is_correct ? "✅" : "❌"}{" "}
                          {activeRoom.own_answer.pass_card_used
                            ? "Pass"
                            : formatSec(activeRoom.own_answer.elapsed_ms)}
                        </span>
                        <span className="speed-vs">vs</span>
                        <span className="speed-chip">
                          {opponentName}：
                          {activeRoom.opponent_answer.is_correct ? "✅" : "❌"}{" "}
                          {activeRoom.opponent_answer.pass_card_used
                            ? "Pass"
                            : formatSec(activeRoom.opponent_answer.elapsed_ms)}
                        </span>
                      </div>
                    </div>
                  )}

                {effectiveOwnAnswer && activeRoom.phase !== "reveal" ? (
                  <div className="radar-banner">
                    <span className="pulse-dot" />
                    <p>
                      已鎖定答案（
                      <strong>
                        {effectiveOwnAnswer.pass_card_used
                          ? "使用 Pass 卡跳過"
                          : effectiveOwnAnswer.response}
                      </strong>{" "}
                      · 反應 {formatSec(effectiveOwnAnswer.elapsed_ms)}），等待對手完成作答...
                    </p>
                  </div>
                ) : !effectiveOwnAnswer ? (
                  <form className="battle-options-form" onSubmit={handleSubmitAnswer}>
                    <div className={`battle-options-grid scale-${fontScale}`}>
                      {activeRoom.question.options.map((opt, idx) => {
                        const picked = selectedOption === opt;
                        return (
                          <label
                            key={`${activeRoom.current_question}-${idx}`}
                            className={`option-tile option-card-anim ${
                              picked ? "is-selected" : ""
                            }`}
                          >
                            <input
                              type="radio"
                              name="battle-response"
                              value={opt}
                              checked={picked}
                              onChange={() => {
                                playSfx("select");
                                setSelectedOption(opt);
                              }}
                            />
                            <span className="option-letter">
                              {String.fromCharCode(65 + idx)}
                            </span>
                            <span className="option-text">{opt}</span>
                            {picked && (
                              <CheckCircle2 size={17} className="option-check-icon" />
                            )}
                          </label>
                        );
                      })}
                    </div>

                    <div className="battle-submit-row">
                      <button
                        type="submit"
                        className={`btn btn-primary ${selectedOption ? "btn-ready-pulse" : ""}`}
                        disabled={busy || !selectedOption}
                      >
                        <Zap size={16} />
                        {busy ? "傳送作答中..." : "送出答案"}
                      </button>
                      {hasPassCard && (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={handleUsePass}
                          disabled={busy}
                        >
                          <Ticket size={16} />
                          使用 Pass 卡
                        </button>
                      )}
                    </div>
                  </form>
                ) : null}
              </div>
            )}

          {!bossRevealState && activeRoom.status === "completed" && (
            <div
              className={`battle-result-card ${
                activeRoom.winner_id === user.id ? "is-victory" : ""
              }`}
            >
              <div className="result-icon">
                {activeRoom.winner_id === user.id ? (
                  <Trophy size={32} />
                ) : (
                  <Sparkles size={32} />
                )}
              </div>
              <div className="result-copy">
                <h3>
                  {activeRoom.winner_id === user.id
                    ? activeRoom.is_boss
                      ? `🎉 成功擊敗 ${opponentName}！`
                      : "🎉 恭喜獲勝！"
                    : activeRoom.winner_id
                    ? "本場由對手獲勝，再挑戰一次奪回勝利！"
                    : "🤝 勢均力敵，本場平手！"}
                </h3>
                {activeRoom.my_reward && (
                  <p>
                    獎勵同步完成：遊戲幣 +{activeRoom.my_reward.game_points}
                    {activeRoom.my_reward.shop_points
                      ? ` · 商店積分 +${activeRoom.my_reward.shop_points}`
                      : ""}
                    {activeRoom.my_reward.system_points
                      ? ` · 系統積分 +${activeRoom.my_reward.system_points}`
                      : ""}
                    {activeRoom.my_reward.free_wheel_awarded
                      ? " · 🎡 獲得 1 次免費轉盤（已同步至 CCSS 本站）"
                      : ""}
                  </p>
                )}
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setActiveRoom(null)}
              >
                返回對戰大廳
              </button>
            </div>
          )}
        </div>
      )}

      {/* SHARED MODE PICKER & 4-BOSS CHALLENGE GRID */}
      {!activeRoom && (
        <>
          <div className="glass-panel battle-mode-bar">
            <div className="mode-bar-label">
              <Flame size={18} />
              <span>選擇對戰題庫模式（Boss 挑戰 & 真人開房通用）</span>
            </div>
            <div className="mode-pills-row">
              {Object.entries(MODE_LABELS).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`chip-btn mode-pill-lg ${
                    selectedMode === key ? "active" : ""
                  }`}
                  onClick={() => {
                    playSfx("select");
                    setSelectedMode(key);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <section className="boss-arena-section glass-panel">
            <div className="card-heading">
              <Bot size={22} />
              <div>
                <h2>🤖 挑戰四大機器人 Boss（免排隊・0 延遲單人對決）</h2>
                <p>
                  不需要等同學上線，挑一位難度合適的 AI 守門員立刻開戰！打贏可賺遊戲幣與商店積分，擊敗 LV.4 大帝每日首勝再送免費轉盤！
                </p>
              </div>
            </div>

            <div className="boss-cards-grid">
              {bosses.map((boss) => (
                <article
                  key={boss.id}
                  className={`boss-card lv-${boss.level}`}
                  style={{ "--boss-accent": boss.accent } as React.CSSProperties}
                >
                  <div className="boss-card-top">
                    <span className="boss-avatar" aria-hidden="true">
                      {boss.emoji}
                    </span>
                    <div>
                      <span className="boss-tier-badge">{boss.title}</span>
                      <h3>{boss.name}</h3>
                    </div>
                  </div>

                  <p className="boss-desc">{boss.description}</p>

                  <div className="boss-stats-pills">
                    <span>命中率 {Math.round(boss.accuracy * 100)}%</span>
                    <span>
                      手速 {(boss.min_ms / 1000).toFixed(1)}–
                      {(boss.max_ms / 1000).toFixed(1)}s
                    </span>
                  </div>

                  <div className="boss-rewards-box">
                    <span>🏆 勝：+{boss.win_game_points} 遊戲幣 / +{boss.win_shop_points} 商店</span>
                    {boss.free_wheel_daily && (
                      <span className="boss-wheel-bonus">🎡 每日首勝加碼 +1 免費轉盤</span>
                    )}
                  </div>

                  <button
                    type="button"
                    className="btn btn-primary btn-full boss-challenge-btn"
                    disabled={busy || pvpInProgress}
                    onClick={() => void handleStartBoss(boss.id)}
                  >
                    <Swords size={16} />
                    挑戰 {boss.name}
                  </button>
                </article>
              ))}
            </div>
          </section>

          <div className="lobby-two-col">
            <form className="glass-panel lobby-card" onSubmit={handleCreateRoom}>
              <div className="card-heading">
                <Swords size={20} />
                <div>
                  <h2>建立真人對戰房間</h2>
                  <p>與線上的同學 5 題同步比拼，贏家賺取系統積分與免費轉盤</p>
                </div>
              </div>

              <div className="mode-radio-list">
                {Object.entries(MODE_LABELS).map(([key, label]) => (
                  <label
                    key={key}
                    className={`mode-radio-item ${
                      selectedMode === key ? "is-selected" : ""
                    }`}
                  >
                    <input
                      type="radio"
                      name="create-mode"
                      value={key}
                      checked={selectedMode === key}
                      onChange={() => setSelectedMode(key)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>

              <button
                type="submit"
                className="btn btn-primary btn-full"
                disabled={busy || pvpInProgress}
              >
                {pvpInProgress ? "你目前已在對戰中" : "立即建立真人對戰房間"}
              </button>
            </form>

            <div className="glass-panel lobby-card">
              <div className="card-heading">
                <Users size={20} />
                <div>
                  <h2>加入等待中的真人對戰</h2>
                  <p>清單每 3.5 秒自動刷新，看到同學開房立即加入</p>
                </div>
              </div>

              {openRooms.length === 0 ? (
                <div className="empty-state">
                  <ShieldAlert size={22} />
                  <p>
                    目前沒有等待中的真人房間；你可以開一間等同學，或先點上方挑戰 4 位機器人 Boss！
                  </p>
                </div>
              ) : (
                <div className="open-rooms-list">
                  {openRooms.map((room) => (
                    <div key={room.id} className="open-room-row">
                      <div>
                        <strong>
                          #{room.id} · {room.host_name}
                        </strong>
                        <small>{MODE_LABELS[room.mode] || room.mode}</small>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy || pvpInProgress}
                        onClick={() => void handleJoinRoom(room.id)}
                      >
                        立即加入
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
};
