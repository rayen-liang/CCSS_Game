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
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Swords,
  Ticket,
  Timer,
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
import { LevelAvatar } from "../utils/ccssLevel";
import { SentenceBuilderWidget } from "./SentenceBuilderWidget";

interface BattleArenaProps {
  user: GameUser;
  data: GameBootstrapData;
  onSyncNeeded: () => Promise<void> | void;
}

interface LocalPvpAnswer {
  question_index: number;
  response: string;
  elapsed_ms: number;
  pass_card_used: boolean;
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

function readPvpDraft(roomId: number): LocalPvpAnswer[] {
  try {
    const raw = window.sessionStorage.getItem(`ccss_pvp_draft_${roomId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function savePvpDraft(roomId: number, answers: LocalPvpAnswer[]): void {
  try {
    window.sessionStorage.setItem(
      `ccss_pvp_draft_${roomId}`,
      JSON.stringify(answers)
    );
  } catch {
    // Ignore storage quota restrictions.
  }
}

function clearPvpDraft(roomId: number): void {
  try {
    window.sessionStorage.removeItem(`ccss_pvp_draft_${roomId}`);
  } catch {
    // Ignore storage issues.
  }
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
  const [pvpLocalAnswers, setPvpLocalAnswers] = useState<LocalPvpAnswer[]>([]);
  const [calculatingHold, setCalculatingHold] = useState<boolean>(false);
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

  const syncBossCountdown = (timeoutMs = DEFAULT_ROUND_SECONDS * 1000) => {
    deadlineRef.current = Date.now() + timeoutMs;
    setSecondsLeft(Math.max(0, Math.ceil(timeoutMs / 1000)));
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
      const prevStatus = activeRoom?.status;
      const room = await apiRequest<BattleRoomState>(`/api/battles/${roomId}`);
      setActiveRoom(room);
      if (room.status === "active" && !room.own_submitted) {
        const draft = readPvpDraft(room.id);
        setPvpLocalAnswers(draft);
      }
      if (room.status === "completed" && prevStatus !== "completed" && room.own_submitted) {
        // Trigger brief calculating sync reveal before announcing result
        setCalculatingHold(true);
      } else if (room.status === "completed") {
        await maybeCelebrateWin(room);
      }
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
      syncBossCountdown(data.active_boss_battle.round_timeout_ms);
    }
  }, [currentPvpSummary?.id, data.active_boss_battle?.id]);

  // Derived active question for self-paced PvP or Boss
  const isSelfPacedPvpActive = Boolean(
    activeRoom &&
      !activeRoom.is_boss &&
      activeRoom.status === "active" &&
      !activeRoom.own_submitted &&
      !calculatingHold
  );

  const pvpCurrentIdx = pvpLocalAnswers.length;
  const activeQuestionObj = useMemo(() => {
    if (!activeRoom || activeRoom.status !== "active") return null;
    if (activeRoom.is_boss) return activeRoom.question;
    if (activeRoom.own_submitted) return null;
    const list = activeRoom.questions || (activeRoom.question ? [activeRoom.question] : []);
    return list[pvpCurrentIdx] || null;
  }, [activeRoom, pvpCurrentIdx]);

  const displayedQuestionNumber = activeRoom?.is_boss
    ? activeRoom.current_question
    : pvpCurrentIdx;

  // Reset per-question timer cleanly whenever a new question renders on screen
  useEffect(() => {
    setSelectedOption("");
    lastUrgentSecondRef.current = -1;
    if (activeRoom && activeRoom.status === "active" && activeQuestionObj && !bossRevealState) {
      questionShownAtRef.current = performance.now();
      const timeoutMs = activeRoom.round_timeout_ms || DEFAULT_ROUND_SECONDS * 1000;
      deadlineRef.current = Date.now() + timeoutMs;
      setSecondsLeft(Math.ceil(timeoutMs / 1000));
    }
  }, [
    activeRoom?.id,
    activeRoom?.is_boss,
    displayedQuestionNumber,
    activeQuestionObj?.prompt,
    Boolean(bossRevealState),
  ]);

  // Calculating sync transition hold (1.55s) once opponent & player both completed
  useEffect(() => {
    if (!calculatingHold || !activeRoom || activeRoom.status !== "completed") return;
    const timer = window.setTimeout(() => {
      setCalculatingHold(false);
      void maybeCelebrateWin(activeRoom);
    }, 1550);
    return () => window.clearTimeout(timer);
  }, [calculatingHold, activeRoom?.id, activeRoom?.status]);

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

  // Polling ONLY when Host is waiting in room OR finished waiting for opponent in Calculating stage (ZERO polling while answering!)
  useEffect(() => {
    if (!activeRoom || activeRoom.is_boss) return;
    const shouldPollRoom =
      activeRoom.status === "waiting" ||
      (activeRoom.status === "active" && Boolean(activeRoom.own_submitted));
    if (!shouldPollRoom) return;

    const pollTimer = window.setInterval(() => {
      void loadPvpRoom(activeRoom.id, true);
    }, 1600);
    return () => window.clearInterval(pollTimer);
  }, [activeRoom?.id, activeRoom?.is_boss, activeRoom?.status, activeRoom?.own_submitted]);

  // Pure local 20s per-question countdown (works independently for BOTH Self-Paced PvP and Boss!)
  useEffect(() => {
    if (!activeRoom || activeRoom.status !== "active" || !activeQuestionObj || bossRevealState) {
      return;
    }
    if (!activeRoom.is_boss && activeRoom.own_submitted) return;

    const tickTimer = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((deadlineRef.current - Date.now()) / 1000));
      setSecondsLeft(left);
      if (left > 0 && left <= 5 && lastUrgentSecondRef.current !== left) {
        lastUrgentSecondRef.current = left;
        playSfx("urgentTick");
      }
      if (left === 0 && !busy) {
        const timeoutMs = activeRoom.round_timeout_ms || DEFAULT_ROUND_SECONDS * 1000;
        if (activeRoom.is_boss) {
          const fallbackOpt =
            activeQuestionObj.question_type === "sentence_reorder"
              ? selectedOption || (activeQuestionObj.options || []).join(" ")
              : activeQuestionObj.options[0];
          if (fallbackOpt) void submitBossChoice(fallbackOpt, timeoutMs);
        } else {
          void recordPvpLocalStep("", timeoutMs, false);
        }
      }
    }, 200);
    return () => window.clearInterval(tickTimer);
  }, [
    activeRoom?.id,
    activeRoom?.is_boss,
    activeRoom?.status,
    activeRoom?.own_submitted,
    activeQuestionObj?.prompt,
    Boolean(bossRevealState),
    busy,
    pvpLocalAnswers.length,
  ]);

  // Boss reveal auto-advance after 1.85s (skip-able via button)
  useEffect(() => {
    if (!bossRevealState) return;
    const timer = window.setTimeout(() => {
      const next = bossRevealState.nextRoom;
      setBossRevealState(null);
      setActiveRoom(next);
      syncBossCountdown(next.round_timeout_ms);
      void maybeCelebrateWin(next);
    }, 1850);
    return () => window.clearTimeout(timer);
  }, [bossRevealState]);

  const advancePastBossReveal = () => {
    if (!bossRevealState) return;
    const next = bossRevealState.nextRoom;
    setBossRevealState(null);
    setActiveRoom(next);
    syncBossCountdown(next.round_timeout_ms);
    void maybeCelebrateWin(next);
  };

  const submitBossChoice = async (choiceText: string, overrideElapsedMs?: number) => {
    if (!activeRoom || !activeRoom.is_boss || !choiceText || busy || bossRevealState) return;
    const elapsedMs =
      overrideElapsedMs ??
      Math.max(100, Math.round(performance.now() - questionShownAtRef.current));
    setBusy(true);
    setStatusMessage(null);
    playSfx("select");

    try {
      const updated = await apiRequest<BattleRoomState>(
        `/api/battles/boss/${activeRoom.id}/answer`,
        {
          method: "POST",
          body: JSON.stringify({
            response: choiceText,
            question_index: activeRoom.current_question,
            client_elapsed_ms: elapsedMs,
          }),
        }
      );

      if (updated.last_round_reveal) {
        if (updated.last_round_reveal.round_winner === "me") {
          playSfx("success");
        }
        setBossRevealState({
          reveal: updated.last_round_reveal,
          nextRoom: updated,
        });
      } else {
        setActiveRoom(updated);
        syncBossCountdown(updated.round_timeout_ms);
        await maybeCelebrateWin(updated);
      }
    } catch (err: any) {
      setStatusMessage({
        text: err?.message || "送出答案失敗",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const recordPvpLocalStep = async (
    responseText: string,
    overrideElapsedMs?: number,
    usedPass = false
  ) => {
    if (!activeRoom || activeRoom.is_boss || busy) return;
    const qIndex = pvpLocalAnswers.length;
    if (qIndex >= 5) return;
    const timeoutMs = activeRoom.round_timeout_ms || DEFAULT_ROUND_SECONDS * 1000;
    const elapsedMs = Math.min(
      timeoutMs,
      Math.max(
        100,
        Math.round(
          overrideElapsedMs ?? performance.now() - questionShownAtRef.current
        )
      )
    );
    const nextAnswers: LocalPvpAnswer[] = [
      ...pvpLocalAnswers,
      {
        question_index: qIndex,
        response: responseText,
        elapsed_ms: elapsedMs,
        pass_card_used: usedPass,
      },
    ];

    playSfx("select");

    if (nextAnswers.length < 5) {
      savePvpDraft(activeRoom.id, nextAnswers);
      setPvpLocalAnswers(nextAnswers);
      return;
    }

    // All 5 questions answered -> Enter Calculating & Syncing stage!
    clearPvpDraft(activeRoom.id);
    setPvpLocalAnswers(nextAnswers);
    setCalculatingHold(true);
    setBusy(true);
    setStatusMessage(null);

    try {
      const updated = await apiRequest<BattleRoomState>(
        `/api/battles/${activeRoom.id}/submit-run`,
        {
          method: "POST",
          body: JSON.stringify({ answers: nextAnswers }),
        }
      );
      setActiveRoom(updated);
      if (updated.status !== "completed") {
        // Opponent still answering -> stay on Calculating/Waiting screen without auto-hiding it
        setCalculatingHold(false);
      }
    } catch (err: any) {
      setCalculatingHold(false);
      setStatusMessage({
        text: err?.message || "送出對戰成績失敗，請點擊重試同步",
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
    if (!activeRoom || activeRoom.status !== "active" || !activeQuestionObj || busy) {
      return;
    }
    if (!activeRoom.is_boss && activeRoom.own_submitted) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (activeQuestionObj.question_type === "sentence_reorder") return;
      const opts = activeQuestionObj.options || [];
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
      } else if (key === "enter" && selectedOption) {
        e.preventDefault();
        if (activeRoom.is_boss) {
          void submitBossChoice(selectedOption);
        } else {
          void recordPvpLocalStep(selectedOption);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeRoom, activeQuestionObj, selectedOption, busy, bossRevealState, pvpLocalAnswers.length]);

  const handleStartBoss = async (bossId: string) => {
    setBusy(true);
    setStatusMessage(null);
    setBossRevealState(null);
    setCalculatingHold(false);
    try {
      const room = await apiRequest<BattleRoomState>("/api/battles/boss", {
        method: "POST",
        body: JSON.stringify({ boss_id: bossId, mode: selectedMode }),
      });
      playSfx("select");
      setActiveRoom(room);
      syncBossCountdown(room.round_timeout_ms);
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
    setPvpLocalAnswers([]);
    setCalculatingHold(false);
    try {
      const room = await apiRequest<BattleRoomState>("/api/battles", {
        method: "POST",
        body: JSON.stringify({ mode: selectedMode }),
      });
      setActiveRoom(room);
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
    setPvpLocalAnswers([]);
    setCalculatingHold(false);
    try {
      const room = await apiRequest<BattleRoomState>(
        `/api/battles/${roomId}/join`,
        { method: "POST" }
      );
      clearPvpDraft(room.id);
      setActiveRoom(room);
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
    if (!selectedOption || !activeRoom) return;
    if (activeRoom.is_boss) {
      await submitBossChoice(selectedOption);
    } else {
      await recordPvpLocalStep(selectedOption);
    }
  };

  const handleUsePass = async () => {
    if (!activeRoom || busy) return;
    if (!activeRoom.is_boss) {
      await recordPvpLocalStep("Pass", 100, true);
      return;
    }
    setBusy(true);
    setStatusMessage(null);
    try {
      const updated = await apiRequest<BattleRoomState>(
        `/api/battles/boss/${activeRoom.id}/pass`,
        {
          method: "POST",
          body: JSON.stringify({
            question_index: activeRoom.current_question,
          }),
        }
      );
      if (updated.last_round_reveal) {
        setBossRevealState({
          reveal: updated.last_round_reveal,
          nextRoom: updated,
        });
      } else {
        setActiveRoom(updated);
        syncBossCountdown(updated.round_timeout_ms);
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
      clearPvpDraft(activeRoom.id);
      setActiveRoom(null);
      setPvpLocalAnswers([]);
      setBossRevealState(null);
      setCalculatingHold(false);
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
  const isUrgent = Boolean(
    activeRoom?.status === "active" &&
      activeQuestionObj &&
      !bossRevealState &&
      secondsLeft <= 5 &&
      secondsLeft > 0
  );
  const timeProgress = Math.max(
    0,
    Math.min(100, Math.round((secondsLeft / roundTotalSeconds) * 100))
  );
  const pvpInProgress = Boolean(currentPvpSummary);

  const showPvpCalculatingScreen = Boolean(
    activeRoom &&
      !activeRoom.is_boss &&
      (calculatingHold || (activeRoom.status === "active" && activeRoom.own_submitted))
  );

  const localTotalMs = pvpLocalAnswers.reduce((s, a) => s + a.elapsed_ms, 0);

  return (
    <section className="game-section page-enter">
      <div className="section-hero hero-battle glass-panel">
        <div className="hero-copy">
          <span className="eyebrow">ASYNC SELF-PACED PVP · BOT BOSS ARENA</span>
          <h1>⚔️ 英語極速對戰</h1>
          <p>
            真人對戰採用<strong>「雙方獨立計時・零網路卡頓」</strong>模式：各自依畫面計時連續完成 5 題，結束後統一進入<strong>成績同步與結算頁面</strong>比對每題耗時與正確率，再公布最終勝負！也可隨時單人挑戰 4 大難度機器人 Boss。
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
            <span>對戰計時模式</span>
            <strong>各自獨立計時</strong>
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
                <span className="fair-sync-pill">
                  <Gauge size={13} />
                  獨立計時・無延遲
                </span>
              )}
            </div>
            <div className="arena-header-btns">
              {!activeRoom.is_boss &&
                (activeRoom.status === "waiting" || showPvpCalculatingScreen) && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void loadPvpRoom(activeRoom.id)}
                  >
                    <RefreshCw size={14} />
                    手動同步狀態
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

          {/* Scoreboard (hide exact PvP opponent score until Calculating finishes!) */}
          <div className="battle-scoreboard">
            <div
              className={`fighter-box ${
                activeRoom.status === "completed" && !calculatingHold && myWins > oppWins
                  ? "is-leading"
                  : ""
              }`}
            >
              <small>
                我方陣營{" "}
                {activeRoom.status === "completed" && !calculatingHold && myWins > oppWins ? (
                  <Crown size={12} className="inline-crown" />
                ) : null}
              </small>
              <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "8px" }}>
                <LevelAvatar score={data.system_score ?? 0} size="xs" />
                <span>{user.display_name || user.username}</span>
              </span>
              <strong>
                {!activeRoom.is_boss && (isSelfPacedPvpActive || showPvpCalculatingScreen)
                  ? `${activeRoom.own_submitted ? 5 : pvpCurrentIdx} / 5 題`
                  : myWins}
              </strong>
            </div>
            <div className="vs-badge">VS</div>
            <div
              className={`fighter-box ${
                activeRoom.status === "completed" && !calculatingHold && oppWins > myWins
                  ? "is-leading"
                  : ""
              }`}
            >
              <small>
                {activeRoom.is_boss ? "挑戰 Boss" : "真人對手"}{" "}
                {activeRoom.status === "completed" && !calculatingHold && oppWins > myWins ? (
                  <Crown size={12} className="inline-crown" />
                ) : null}
              </small>
              <span>{opponentName}</span>
              <strong>
                {!activeRoom.is_boss && isSelfPacedPvpActive
                  ? "作答中..."
                  : !activeRoom.is_boss && showPvpCalculatingScreen
                  ? `${activeRoom.opponent_answered_count ?? 0} / 5 題`
                  : oppWins}
              </strong>
            </div>
          </div>

          {activeRoom.status === "waiting" && (
            <div className="battle-waiting-state">
              <div className="radar-banner">
                <span className="pulse-dot" />
                <p>正在等待同學加入房間；對方加入後雙方將立即各自獨立開始計時作答 5 題！</p>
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

          {/* Boss Between-Round Quick Reveal Banner */}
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

          {/* SELF-PACED QUESTION STAGE (PVP Q1..Q5 OR BOSS ACTIVE Q) */}
          {!bossRevealState &&
            activeRoom.status === "active" &&
            !showPvpCalculatingScreen &&
            activeQuestionObj && (
              <div className="battle-question-stage">
                <div className="round-progress-dots" aria-label="作答進度">
                  {Array.from({ length: 5 }, (_, i) => (
                    <span
                      key={i}
                      className={`round-dot ${
                        i < displayedQuestionNumber
                          ? "is-done"
                          : i === displayedQuestionNumber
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
                    第 {displayedQuestionNumber + 1} / 5 題
                    {!activeRoom.is_boss ? "（獨立計時中）" : ""}
                  </span>
                  <div className="round-controls">
                    <span className="hotkey-hint">
                      <Keyboard size={13} />
                      按 1–4 或 A–D 選答，Enter 前進下一題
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

                <div
                  key={`prompt-${displayedQuestionNumber}`}
                  className={`battle-prompt scale-${fontScale}`}
                >
                  {activeQuestionObj.prompt}
                </div>

                <form className="battle-options-form" onSubmit={handleSubmitAnswer}>
                  {activeQuestionObj.question_type === "sentence_reorder" ? (
                    <div className={`scale-${fontScale}`}>
                      <SentenceBuilderWidget
                        tokens={activeQuestionObj.options || []}
                        value={selectedOption}
                        onChange={(nextSentence) => setSelectedOption(nextSentence)}
                        disabled={busy}
                        variant="battle"
                      />
                    </div>
                  ) : (
                    <div className={`battle-options-grid scale-${fontScale}`}>
                      {activeQuestionObj.options.map((opt, idx) => {
                        const picked = selectedOption === opt;
                        return (
                          <label
                            key={`${displayedQuestionNumber}-${idx}`}
                            className={`option-tile option-card-anim ${
                              picked ? "is-selected" : ""
                            }`}
                            style={{ "--opt-i": idx } as React.CSSProperties}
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
                  )}

                  <div className="battle-submit-row">
                    <button
                      type="submit"
                      className={`btn btn-primary ${selectedOption ? "btn-ready-pulse" : ""}`}
                      disabled={busy || !selectedOption}
                    >
                      <Zap size={16} />
                      {activeRoom.is_boss
                        ? busy
                          ? "送出中..."
                          : "送出答案"
                        : displayedQuestionNumber === 4
                        ? "提交第 5 題並計算成績"
                        : "確認並立刻進入下一題 →"}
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
              </div>
            )}

          {/* PVP CALCULATING & SYNCING SCREEN */}
          {showPvpCalculatingScreen && (
            <div className="calculating-stage-card" role="status" aria-live="polite">
              <div className="calc-header">
                <div className="calc-spinner-badge">
                  <Loader2 size={28} className="spin-fast" />
                </div>
                <div>
                  <span className="eyebrow">
                    {activeRoom.status === "completed"
                      ? "SYNC COMPLETE · 雙方成績核對完畢"
                      : "CALCULATING & SYNCING · 計算成績與同步戰果"}
                  </span>
                  <h3>
                    {activeRoom.status === "completed"
                      ? "⚡ 雙方皆已完賽！正在比對每題耗時與正確率，即將揭曉勝負..."
                      : busy
                      ? "正在上傳你的 5 題作答時間與紀錄..."
                      : `你的 5 題已同步完畢！正在等待 ${opponentName} 完成作答後結算...`}
                  </h3>
                </div>
              </div>

              <div className="calc-progress-track" aria-hidden="true">
                <div
                  className={`calc-progress-fill ${
                    activeRoom.status === "completed" ? "is-done" : "is-waiting"
                  }`}
                />
              </div>

              <div className="calc-summary-metrics">
                <div className="calc-metric">
                  <Timer size={16} />
                  <div>
                    <small>我的 5 題總耗時</small>
                    <strong>
                      {activeRoom.my_stats
                        ? formatSec(activeRoom.my_stats.total_ms)
                        : formatSec(localTotalMs)}
                    </strong>
                  </div>
                </div>
                <div className="calc-metric">
                  <CheckCircle2 size={16} />
                  <div>
                    <small>我的正確率（同步驗證）</small>
                    <strong>
                      {activeRoom.my_stats
                        ? `${activeRoom.my_stats.accuracy_pct}% (${activeRoom.my_stats.correct_count}/5)`
                        : "結算計算中..."}
                    </strong>
                  </div>
                </div>
                <div className="calc-metric">
                  <Users size={16} />
                  <div>
                    <small>對手同步進度</small>
                    <strong>
                      {activeRoom.status === "completed"
                        ? "5 / 5 題已同步"
                        : `${activeRoom.opponent_answered_count ?? 0} / 5 題`}
                    </strong>
                  </div>
                </div>
              </div>

              {(activeRoom.breakdown?.length || pvpLocalAnswers.length > 0) && (
                <div className="calc-my-runs">
                  {(activeRoom.breakdown?.length
                    ? activeRoom.breakdown.map((row) => ({
                        q: row.question_index + 1,
                        resp: row.my_pass_used ? "Pass" : row.my_response || "未作答",
                        ms: row.my_elapsed_ms,
                        correct: activeRoom.my_stats ? row.my_correct : null,
                      }))
                    : pvpLocalAnswers.map((a) => ({
                        q: a.question_index + 1,
                        resp: a.pass_card_used ? "Pass" : a.response || "未作答",
                        ms: a.elapsed_ms,
                        correct: null as boolean | null,
                      }))
                  ).map((item) => (
                    <div key={item.q} className="calc-run-chip">
                      <span>Q{item.q}</span>
                      <strong>
                        {item.correct === true ? "✅ " : item.correct === false ? "❌ " : ""}
                        {item.resp}
                      </strong>
                      <small>{formatSec(item.ms)}</small>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* FINAL COMPLETED RESULT SCREEN (WITH STATS + BREAKDOWN FOR PVP) */}
          {!bossRevealState &&
            !showPvpCalculatingScreen &&
            activeRoom.status === "completed" && (
              <div className="battle-final-wrapper">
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
                          : "🎉 比賽結果公布：恭喜你獲勝！"
                        : activeRoom.winner_id
                        ? `比賽結果公布：本場由 ${opponentName} 獲勝！`
                        : "🤝 比賽結果公布：勢均力敵，本場平手！"}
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
                    onClick={() => {
                      setPvpLocalAnswers([]);
                      setActiveRoom(null);
                    }}
                  >
                    返回對戰大廳
                  </button>
                </div>

                {/* PvP Accuracy & Speed Side-by-Side Comparison */}
                {!activeRoom.is_boss && activeRoom.my_stats && activeRoom.opponent_stats && (
                  <div className="pvp-stats-compare">
                    <div className="compare-box">
                      <h4 style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
                        <LevelAvatar score={data.system_score ?? 0} size="xs" />
                        <span>{user.display_name || user.username}（我方）</span>
                      </h4>
                      <div className="compare-row">
                        <span>正確率</span>
                        <strong>
                          {activeRoom.my_stats.accuracy_pct}% ({activeRoom.my_stats.correct_count}/5)
                        </strong>
                      </div>
                      <div className="compare-row">
                        <span>總耗時 / 均題</span>
                        <strong>
                          {formatSec(activeRoom.my_stats.total_ms)} /{" "}
                          {formatSec(activeRoom.my_stats.avg_ms)}
                        </strong>
                      </div>
                      <div className="compare-row">
                        <span>回合勝題數</span>
                        <strong>{activeRoom.my_stats.round_wins} 題</strong>
                      </div>
                    </div>

                    <div className="compare-box">
                      <h4>{opponentName}（對手）</h4>
                      <div className="compare-row">
                        <span>正確率</span>
                        <strong>
                          {activeRoom.opponent_stats.accuracy_pct}% (
                          {activeRoom.opponent_stats.correct_count}/5)
                        </strong>
                      </div>
                      <div className="compare-row">
                        <span>總耗時 / 均題</span>
                        <strong>
                          {formatSec(activeRoom.opponent_stats.total_ms)} /{" "}
                          {formatSec(activeRoom.opponent_stats.avg_ms)}
                        </strong>
                      </div>
                      <div className="compare-row">
                        <span>回合勝題數</span>
                        <strong>{activeRoom.opponent_stats.round_wins} 題</strong>
                      </div>
                    </div>
                  </div>
                )}

                {/* PvP 5-Question Round Breakdown */}
                {!activeRoom.is_boss &&
                  activeRoom.breakdown &&
                  activeRoom.breakdown.length > 0 && (
                    <div className="pvp-breakdown-list">
                      <h4>每題答題時間與正確率明細</h4>
                      {activeRoom.breakdown.map((row) => (
                        <div
                          key={row.question_index}
                          className={`breakdown-row tone-${row.round_winner || "tie"}`}
                        >
                          <div className="breakdown-q">
                            <span className="q-num">Q{row.question_index + 1}</span>
                            <div>
                              <strong>{row.prompt}</strong>
                              <small>正解：{row.correct_answer}</small>
                            </div>
                          </div>
                          <div className="breakdown-duel">
                            <span className="duel-side">
                              你：{row.my_correct ? "✅" : "❌"}{" "}
                              {row.my_pass_used ? "Pass" : row.my_response || "逾時"}（
                              {formatSec(row.my_elapsed_ms)}）
                            </span>
                            <span className="duel-side">
                              {opponentName}：{row.opp_correct ? "✅" : "❌"}{" "}
                              {row.opp_pass_used ? "Pass" : row.opp_response || "逾時"}（
                              {formatSec(row.opp_elapsed_ms ?? 0)}）
                            </span>
                            <span className={`winner-tag tag-${row.round_winner || "tie"}`}>
                              {row.round_winner === "me"
                                ? "你贏得本題"
                                : row.round_winner === "opponent"
                                ? "對手贏得本題"
                                : "平手"}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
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
                  <p>雙方配對後各自計時作答 5 題，結束後統一計算正確率與耗時揭曉勝負</p>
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
                  <p>清單每 3.5 秒自動刷新，加入後直接開始作答 5 題</p>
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
