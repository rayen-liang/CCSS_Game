import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  BookOpenCheck,
  CheckCircle2,
  Eye,
  EyeOff,
  Flame,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import { apiRequest, resolveCcssMainUrl } from "../api";
import type { GameWrongQuestionItem, GameWrongQuestionsPayload } from "../types";
import { playSfx } from "../utils/arcadeFx";
import { SentenceBuilderWidget } from "./SentenceBuilderWidget";

interface MistakesArenaProps {
  onSyncNeeded: () => Promise<void> | void;
}

type SourceFilter = "all" | "battle" | "word_city_mine" | "sentence_reorder" | "world_boss";
type StatusFilter = "all" | "pending" | "reviewed";

const SOURCE_META: Record<
  GameWrongQuestionItem["source_game"],
  { label: string; icon: string; group: SourceFilter }
> = {
  battle_pvp: { label: "英語對戰（真人 PK）", icon: "⚔️", group: "battle" },
  battle_boss: { label: "英語對戰（AI Boss）", icon: "🤖", group: "battle" },
  word_city_mine: { label: "Word City 地雷戰", icon: "🏙️", group: "word_city_mine" },
  sentence_reorder: { label: "句子重組特訓", icon: "🧩", group: "sentence_reorder" },
  world_boss_attack: { label: "暗夜魔王攻擊題", icon: "👹", group: "world_boss" },
  world_boss_counter: { label: "暗夜魔王反擊閃避", icon: "🚨", group: "world_boss" },
};

export const MistakesArena: React.FC<MistakesArenaProps> = ({ onSyncNeeded }) => {
  const [payload, setPayload] = useState<GameWrongQuestionsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchText, setSearchText] = useState("");
  const [revealedIds, setRevealedIds] = useState<Record<number, boolean>>({});
  const [practicingId, setPracticingId] = useState<number | null>(null);
  const [practiceResponse, setPracticeResponse] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [feedbackMap, setFeedbackMap] = useState<
    Record<number, { ok: boolean; text: string }>
  >({});

  const mainUrl = resolveCcssMainUrl();

  const loadMistakes = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<GameWrongQuestionsPayload>("/api/mistakes");
      setPayload(res);
    } catch (err: any) {
      setError(err?.message || "無法載入我的錯題清單");
    } finally {
      if (showLoader) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMistakes(true);
  }, [loadMistakes]);

  const items = useMemo(() => payload?.items ?? [], [payload?.items]);

  const filteredItems = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return items.filter((item) => {
      const meta = SOURCE_META[item.source_game] ?? { group: "battle" as SourceFilter };
      if (sourceFilter !== "all" && meta.group !== sourceFilter) return false;
      if (statusFilter === "pending" && item.reviewed_correct) return false;
      if (statusFilter === "reviewed" && !item.reviewed_correct) return false;
      if (q) {
        const hay = `${item.prompt} ${item.category} ${item.correct_answer} ${item.last_response}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, sourceFilter, statusFilter, searchText]);

  const handleSubmitReview = async (item: GameWrongQuestionItem, event: React.FormEvent) => {
    event.preventDefault();
    if (!practiceResponse.trim() || busyId === item.id) return;
    setBusyId(item.id);
    try {
      const res = await apiRequest<{
        is_correct: boolean;
        correct_answer: string;
        explanation: string;
        reward_shop_points?: number;
        reward_game_points?: number;
        item: GameWrongQuestionItem;
      }>(`/api/mistakes/${item.id}/review`, {
        method: "POST",
        body: JSON.stringify({ response: practiceResponse }),
      });
      setPayload((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((row) => (row.id === item.id ? res.item : row)),
              summary: {
                ...prev.summary,
                pending_count: prev.items.filter((row) =>
                  row.id === item.id ? !res.item.reviewed_correct : !row.reviewed_correct
                ).length,
                reviewed_count: prev.items.filter((row) =>
                  row.id === item.id ? res.item.reviewed_correct : row.reviewed_correct
                ).length,
              },
            }
          : prev
      );
      if (res.is_correct) {
        playSfx("success");
        setFeedbackMap((prev) => ({
          ...prev,
          [item.id]: {
            ok: true,
            text: `✅ 訂正答對！已標記為完成複習${res.reward_game_points ? `，獲得 +${res.reward_game_points} 遊戲幣` : ""}${res.reward_shop_points ? `、+${res.reward_shop_points} 商店積分` : ""}。`,
          },
        }));
        setPracticingId(null);
        setPracticeResponse("");
        setRevealedIds((prev) => ({ ...prev, [item.id]: true }));
      } else {
        playSfx("mineAlarm");
        setFeedbackMap((prev) => ({
          ...prev,
          [item.id]: {
            ok: false,
            text: `❌ 這題還需要加強！正解是：${res.correct_answer}`,
          },
        }));
        setRevealedIds((prev) => ({ ...prev, [item.id]: true }));
      }
      await onSyncNeeded();
    } catch (err: any) {
      playSfx("mineAlarm");
      setFeedbackMap((prev) => ({
        ...prev,
        [item.id]: { ok: false, text: err?.message || "送出訂正答案失敗" },
      }));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteMistake = async (mistakeId: number) => {
    if (busyId === mistakeId) return;
    setBusyId(mistakeId);
    try {
      await apiRequest(`/api/mistakes/${mistakeId}`, { method: "DELETE" });
      playSfx("select");
      setPayload((prev) => {
        if (!prev) return prev;
        const nextItems = prev.items.filter((r) => r.id !== mistakeId);
        const pending = nextItems.filter((r) => !r.reviewed_correct).length;
        return {
          items: nextItems,
          summary: {
            total_count: nextItems.length,
            pending_count: pending,
            reviewed_count: nextItems.length - pending,
          },
        };
      });
      await onSyncNeeded();
    } catch (err: any) {
      setError(err?.message || "移除錯題失敗");
    } finally {
      setBusyId(null);
    }
  };

  if (loading && !payload) {
    return (
      <div className="glass-panel loading-card inline-loader">
        <Loader2 size={26} className="spin-fast" />
        <span>正在整理你在各遊戲中的錯題筆記本...</span>
      </div>
    );
  }

  return (
    <div className="arena-section mistakes-arena">
      <section className="glass-panel mistakes-hero-card">
        <div>
          <div className="home-hero-badges">
            <span className="pill-chip pill-chip--warn">GAME MISTAKE NOTEBOOK</span>
            <span className="pill-chip">自動收錄所有遊戲答錯題目 · 與 CCSS 本站「我的錯題」互通</span>
          </div>
          <h2>📒 我的遊戲錯題本</h2>
          <p className="muted">
            你在「英語對戰（PK / AI Boss）」、「Word City 地雷挑戰」、「句子重組」與「暗夜魔王討伐」答錯的題目都會自動收錄於此，支援原地重新作答訂正，並同步至 CCSS 本站「我的作答 → 我的錯題」。
          </p>
        </div>

        <div className="mistakes-summary-boxes">
          <div className="metric-box">
            <span>待訂正錯題</span>
            <strong className="highlight-red">{payload?.summary.pending_count ?? 0}</strong>
          </div>
          <div className="metric-box">
            <span>已訂正複習</span>
            <strong className="highlight-green">{payload?.summary.reviewed_count ?? 0}</strong>
          </div>
          <div className="metric-box">
            <span>累計收錄</span>
            <strong>{payload?.summary.total_count ?? 0}</strong>
          </div>
        </div>
      </section>

      {error && (
        <div className="alert-banner alert-error" role="alert">
          {error}
        </div>
      )}

      <section className="glass-panel mistakes-toolbar">
        <div className="shop-filter-row" role="tablist" aria-label="遊戲來源篩選">
          {(
            [
              ["all", "全部遊戲"],
              ["battle", "⚔️ 英語對戰"],
              ["word_city_mine", "🏙️ Word City 地雷"],
              ["sentence_reorder", "🧩 句子重組"],
              ["world_boss", "👹 暗夜魔王"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={sourceFilter === key}
              className={`shop-filter-pill ${sourceFilter === key ? "active" : ""}`}
              onClick={() => setSourceFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="mistakes-toolbar-secondary">
          <div className="mistakes-status-pills">
            {(
              [
                ["all", "全部狀態"],
                ["pending", "❌ 待訂正"],
                ["reviewed", "✅ 已訂正"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`chip-btn ${statusFilter === key ? "active" : ""}`}
                onClick={() => setStatusFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="mistakes-search-wrap">
            <Search size={15} />
            <input
              type="search"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="搜尋題幹、單字或答案..."
              aria-label="搜尋錯題"
            />
          </div>

          <div className="mistakes-toolbar-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void loadMistakes(true)}
            >
              <RefreshCw size={14} />
              重新整理
            </button>
            <a
              href={`${mainUrl}/?tab=records`}
              className="btn btn-secondary btn-sm"
            >
              CCSS 本站我的錯題
              <ArrowUpRight size={14} />
            </a>
          </div>
        </div>
      </section>

      {filteredItems.length === 0 ? (
        <div className="glass-panel mistakes-empty-card">
          <BookOpenCheck size={36} />
          <h3>{items.length === 0 ? "目前還沒有遊戲錯題紀錄！" : "沒有符合篩選條件的錯題"}</h3>
          <p className="muted">
            {items.length === 0
              ? "只要在英語對戰、Word City 拆彈、句子重組或暗夜魔王中答錯任何一題，就會自動幫你整理在這裡方便複習。"
              : "可以切換上方來源篩選或清除搜尋關鍵字。"}
          </p>
        </div>
      ) : (
        <div className="mistakes-cards-list">
          {filteredItems.map((item) => {
            const meta = SOURCE_META[item.source_game] ?? {
              label: "競技場題目",
              icon: "🎯",
              group: "battle" as SourceFilter,
            };
            const isRevealed = Boolean(revealedIds[item.id]);
            const isPracticing = practicingId === item.id;
            const feedback = feedbackMap[item.id];

            return (
              <article
                key={item.id}
                className={`glass-panel mistake-card ${item.reviewed_correct ? "is-reviewed" : "is-pending"}`}
              >
                <div className="mistake-card-head">
                  <div className="mistake-card-badges">
                    <span className="pill-chip pill-chip--primary">
                      {meta.icon} {meta.label}
                    </span>
                    <span className="pill-chip">
                      {item.category} · {item.difficulty}
                    </span>
                    <span className="pill-chip pill-chip--warn">
                      <Flame size={12} /> 錯 ×{item.wrong_count}
                    </span>
                    {item.reviewed_correct ? (
                      <span className="pill-chip pill-chip--success">
                        <CheckCircle2 size={12} /> 已訂正複習
                      </span>
                    ) : (
                      <span className="pill-chip mistake-pending-pill">⏳ 待訂正</span>
                    )}
                  </div>

                  <div className="mistake-card-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setPracticingId((prev) => (prev === item.id ? null : item.id));
                        setPracticeResponse("");
                      }}
                    >
                      <RotateCcw size={14} />
                      {isPracticing ? "收合重練" : "立即重新訂正"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        setRevealedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                      }
                    >
                      {isRevealed ? <EyeOff size={14} /> : <Eye size={14} />}
                      {isRevealed ? "隱藏解析" : "查看正解"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-icon"
                      title="移除此錯題"
                      aria-label="移除此錯題"
                      disabled={busyId === item.id}
                      onClick={() => void handleDeleteMistake(item.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                <h3 className="mistake-card-prompt">{item.prompt}</h3>

                <div className="mistake-last-answer">
                  <span>你上次的答案：</span>
                  <code>{item.last_response || "未作答"}</code>
                </div>

                {feedback && (
                  <div
                    className={`alert-banner ${feedback.ok ? "alert-success" : "alert-error"}`}
                    role="status"
                  >
                    {feedback.text}
                  </div>
                )}

                {isRevealed && (
                  <div className="mistake-answer-reveal">
                    <div>
                      <strong>✅ 正確答案：</strong>
                      <span>{item.correct_answer}</span>
                    </div>
                    {item.explanation && (
                      <p className="muted" style={{ margin: "6px 0 0" }}>
                        💡 解析：{item.explanation}
                      </p>
                    )}
                  </div>
                )}

                {isPracticing && (
                  <form
                    className="mistake-practice-form"
                    onSubmit={(e) => void handleSubmitReview(item, e)}
                  >
                    {item.question_type === "sentence_reorder" ? (
                      <SentenceBuilderWidget
                        tokens={item.options || []}
                        value={practiceResponse}
                        onChange={setPracticeResponse}
                        disabled={busyId === item.id}
                        variant="battle"
                      />
                    ) : (
                      <div className="battle-options-grid">
                        {(item.options || []).map((opt, idx) => {
                          const picked = practiceResponse === opt;
                          return (
                            <label
                              key={`${item.id}-${idx}`}
                              className={`option-tile ${picked ? "is-selected" : ""}`}
                            >
                              <input
                                type="radio"
                                name={`mistake-review-${item.id}`}
                                value={opt}
                                checked={picked}
                                onChange={() => {
                                  playSfx("select");
                                  setPracticeResponse(opt);
                                }}
                              />
                              <span className="option-letter">
                                {String.fromCharCode(65 + idx)}
                              </span>
                              <span className="option-text">{opt}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                    <div className="mistake-practice-submit">
                      <button
                        type="submit"
                        className="btn btn-primary btn-sm"
                        disabled={busyId === item.id || !practiceResponse.trim()}
                      >
                        {busyId === item.id ? (
                          <>
                            <Loader2 size={14} className="spin-fast" />
                            核對中...
                          </>
                        ) : (
                          "送出訂正答案"
                        )}
                      </button>
                    </div>
                  </form>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
