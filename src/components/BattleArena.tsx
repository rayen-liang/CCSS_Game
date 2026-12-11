import React, { useEffect, useMemo, useRef, useState } from "react";
import confetti from "canvas-confetti";
import {
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Swords,
  Ticket,
  Trophy,
  Users,
  XCircle,
} from "lucide-react";
import { apiRequest } from "../api";
import type { BattleRoomState, GameBootstrapData, GameUser } from "../types";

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

export const BattleArena: React.FC<BattleArenaProps> = ({
  user,
  data,
  onSyncNeeded,
}) => {
  const [selectedMode, setSelectedMode] = useState<string>("en_to_zh");
  const [fontScale, setFontScale] = useState<"sm" | "md" | "lg">("md");
  const [activeRoom, setActiveRoom] = useState<BattleRoomState | null>(null);
  const [selectedOption, setSelectedOption] = useState<string>("");
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [busy, setBusy] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{
    text: string;
    tone: "success" | "error" | "info";
  } | null>(null);

  const deadlineRef = useRef<number>(0);
  const celebratedRoomRef = useRef<number | null>(null);

  const currentSummary = useMemo(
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

  const loadRoom = async (roomId: number, silent = false) => {
    try {
      const room = await apiRequest<BattleRoomState>(`/api/battles/${roomId}`);
      setActiveRoom(room);
      deadlineRef.current = Date.now() + Math.max(0, room.remaining_ms || 0);
      setSecondsLeft(Math.max(0, Math.ceil((room.remaining_ms || 0) / 1000)));
      if (
        room.status === "completed" &&
        room.winner_id === user.id &&
        celebratedRoomRef.current !== room.id
      ) {
        celebratedRoomRef.current = room.id;
        confetti({ particleCount: 90, spread: 75, origin: { y: 0.6 } });
        await onSyncNeeded();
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

  useEffect(() => {
    if (!currentSummary) {
      if (activeRoom && activeRoom.status !== "completed") {
        setActiveRoom(null);
      }
      return;
    }
    void loadRoom(currentSummary.id, true);
  }, [currentSummary?.id]);

  useEffect(() => {
    setSelectedOption("");
  }, [activeRoom?.id, activeRoom?.current_question]);

  useEffect(() => {
    if (!activeRoom) return;
    if (activeRoom.status === "completed" || activeRoom.status === "cancelled") {
      return;
    }
    const pollTimer = window.setInterval(() => {
      void loadRoom(activeRoom.id, true);
    }, 1200);
    const tickTimer = window.setInterval(() => {
      const left = Math.max(
        0,
        Math.ceil((deadlineRef.current - Date.now()) / 1000)
      );
      setSecondsLeft(left);
    }, 250);
    return () => {
      window.clearInterval(pollTimer);
      window.clearInterval(tickTimer);
    };
  }, [activeRoom?.id, activeRoom?.status]);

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
      deadlineRef.current = Date.now() + Math.max(0, room.remaining_ms || 0);
      setSecondsLeft(Math.max(0, Math.ceil((room.remaining_ms || 0) / 1000)));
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
      deadlineRef.current = Date.now() + Math.max(0, room.remaining_ms || 0);
      setSecondsLeft(Math.max(0, Math.ceil((room.remaining_ms || 0) / 1000)));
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
    if (!activeRoom || !selectedOption) return;
    setBusy(true);
    setStatusMessage(null);
    try {
      const updated = await apiRequest<BattleRoomState>(
        `/api/battles/${activeRoom.id}/answer`,
        {
          method: "POST",
          body: JSON.stringify({
            response: selectedOption,
            question_index: activeRoom.current_question,
          }),
        }
      );
      setActiveRoom(updated);
      deadlineRef.current = Date.now() + Math.max(0, updated.remaining_ms || 0);
      setSecondsLeft(Math.max(0, Math.ceil((updated.remaining_ms || 0) / 1000)));
      if (updated.status === "completed") {
        await onSyncNeeded();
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

  const handleUsePass = async () => {
    if (!activeRoom) return;
    setBusy(true);
    setStatusMessage(null);
    try {
      const updated = await apiRequest<BattleRoomState>(
        `/api/battles/${activeRoom.id}/pass`,
        {
          method: "POST",
          body: JSON.stringify({
            question_index: activeRoom.current_question,
          }),
        }
      );
      setActiveRoom(updated);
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
      await apiRequest(`/api/battles/${activeRoom.id}/cancel`, {
        method: "POST",
      });
      setActiveRoom(null);
      setStatusMessage({ text: "已取消對戰房間。", tone: "info" });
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
    ? activeRoom.host_id === user.id
      ? activeRoom.guest_name || "等待對手"
      : activeRoom.host_name || "對手"
    : "";

  const myWins = Number(activeRoom?.my_round_wins || 0);
  const oppWins = Number(activeRoom?.opponent_round_wins || 0);

  return (
    <section className="game-section">
      <div className="section-hero hero-battle glass-panel">
        <div className="hero-copy">
          <span className="eyebrow">LIVE PVP ARENA · 5 ROUNDS</span>
          <h1>⚔️ 英語即時對戰</h1>
          <p>
            與線上的同學展開五回合極速對決，答對且速度更快者奪得該題勝利！贏家獲得{" "}
            <strong>系統積分</strong>、<strong>遊戲積分</strong> 與{" "}
            <strong>免費轉盤次數</strong>（自動同步回 CCSS 本站）。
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
            <span>等待中房間</span>
            <strong>{data.open_battles.length}</strong>
          </div>
          <div className="metric-box">
            <span>對戰賽制</span>
            <strong>5 題對決</strong>
          </div>
        </div>
      </div>

      {statusMessage && (
        <div className={`alert-banner alert-${statusMessage.tone}`} role="status">
          {statusMessage.text}
        </div>
      )}

      {activeRoom && (
        <div className="arena-card glass-panel">
          <div className="arena-card-header">
            <div className="arena-room-title">
              <Swords size={20} />
              <h2>對戰房間 #{activeRoom.id}</h2>
              <span className="mode-chip">
                {MODE_LABELS[activeRoom.mode] || activeRoom.mode}
              </span>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void loadRoom(activeRoom.id)}
            >
              <RefreshCw size={14} />
              刷新房間
            </button>
          </div>

          <div className="battle-scoreboard">
            <div className={`fighter-box ${myWins > oppWins ? "is-leading" : ""}`}>
              <small>我方陣營</small>
              <span>{user.display_name || user.username}</span>
              <strong>{myWins}</strong>
            </div>
            <div className="vs-badge">VS</div>
            <div className={`fighter-box ${oppWins > myWins ? "is-leading" : ""}`}>
              <small>挑戰對手</small>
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

          {activeRoom.status === "active" && activeRoom.question && (
            <div className="battle-question-stage">
              <div className="round-bar">
                <span className="round-pill">
                  第 {activeRoom.current_question + 1} / 5 題
                </span>
                <div className="round-controls">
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
                  <span
                    className={`countdown-pill ${secondsLeft <= 5 ? "is-urgent" : ""}`}
                  >
                    <Clock size={15} />
                    <strong>{secondsLeft}s</strong>
                  </span>
                </div>
              </div>

              <div className={`battle-prompt scale-${fontScale}`}>
                {activeRoom.question.prompt}
              </div>

              {activeRoom.phase === "reveal" && activeRoom.correct_answer && (
                <div className="alert-banner alert-success">
                  <CheckCircle2 size={17} />
                  <span>正確答案：{activeRoom.correct_answer}</span>
                </div>
              )}

              {activeRoom.own_answer ? (
                <div className="radar-banner">
                  <span className="pulse-dot" />
                  <p>
                    已送出答案（
                    <strong>
                      {activeRoom.own_answer.pass_card_used
                        ? "使用 Pass 卡跳過"
                        : activeRoom.own_answer.response}
                    </strong>
                    ），等待對手作答或倒數結束...
                  </p>
                </div>
              ) : (
                <form className="battle-options-form" onSubmit={handleSubmitAnswer}>
                  <div className={`battle-options-grid scale-${fontScale}`}>
                    {activeRoom.question.options.map((opt, idx) => (
                      <label
                        key={`${activeRoom.current_question}-${idx}`}
                        className={`option-tile ${
                          selectedOption === opt ? "is-selected" : ""
                        }`}
                      >
                        <input
                          type="radio"
                          name="battle-response"
                          value={opt}
                          checked={selectedOption === opt}
                          onChange={() => setSelectedOption(opt)}
                        />
                        <span className="option-letter">
                          {String.fromCharCode(65 + idx)}
                        </span>
                        <span className="option-text">{opt}</span>
                      </label>
                    ))}
                  </div>

                  <div className="battle-submit-row">
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={busy || !selectedOption}
                    >
                      送出答案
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
              )}
            </div>
          )}

          {activeRoom.status === "completed" && (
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
                    ? "🎉 恭喜獲勝！"
                    : activeRoom.winner_id
                    ? "本場由對手獲勝，繼續加油！"
                    : "🤝 本場平手！"}
                </h3>
                {activeRoom.my_reward && (
                  <p>
                    獎勵同步完成：遊戲積分 +{activeRoom.my_reward.game_points} ·
                    系統積分 +{activeRoom.my_reward.system_points}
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
                返回大廳再開一場
              </button>
            </div>
          )}
        </div>
      )}

      <div className="lobby-two-col">
        <form className="glass-panel lobby-card" onSubmit={handleCreateRoom}>
          <div className="card-heading">
            <Swords size={20} />
            <div>
              <h2>建立新對戰房間</h2>
              <p>選擇題型並開房等待同學加入，每場 5 題</p>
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
            disabled={busy || Boolean(currentSummary)}
          >
            {currentSummary ? "你目前已在對戰中" : "立即建立對戰房間"}
          </button>
        </form>

        <div className="glass-panel lobby-card">
          <div className="card-heading">
            <Users size={20} />
            <div>
              <h2>加入等待中的對戰</h2>
              <p>選擇任一等待中房間立即配對開打</p>
            </div>
          </div>

          {data.open_battles.length === 0 ? (
            <div className="empty-state">
              <ShieldAlert size={22} />
              <p>目前沒有等待中的房間，不妨自己開一間邀請同學！</p>
            </div>
          ) : (
            <div className="open-rooms-list">
              {data.open_battles.map((room) => (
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
                    disabled={busy || Boolean(currentSummary)}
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
    </section>
  );
};
