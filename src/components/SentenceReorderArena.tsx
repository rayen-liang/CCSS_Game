import React, { useCallback, useEffect, useState } from "react";
import confetti from "canvas-confetti";
import {
  ArrowRight,
  CheckCircle2,
  Coins,
  Disc3,
  Flame,
  Loader2,
  Puzzle,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  XCircle,
} from "lucide-react";
import { apiRequest } from "../api";
import type { ReorderQuestionsPayload, ReorderSubmitResult } from "../types";
import { playSfx } from "../utils/arcadeFx";
import { SentenceBuilderWidget } from "./SentenceBuilderWidget";

interface SentenceReorderArenaProps {
  onSyncNeeded: () => Promise<void>;
}

export const SentenceReorderArena: React.FC<SentenceReorderArenaProps> = ({
  onSyncNeeded,
}) => {
  const [payload, setPayload] = useState<ReorderQuestionsPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [currentIdx, setCurrentIdx] = useState<number>(0);
  const [responseSentence, setResponseSentence] = useState<string>("");
  const [fontScale, setFontScale] = useState<"sm" | "md" | "lg">("md");
  const [streak, setStreak] = useState<number>(0);
  const [submitResult, setSubmitResult] = useState<ReorderSubmitResult | null>(null);

  const loadQuestions = useCallback(async () => {
    setLoading(true);
    setError(null);
    setSubmitResult(null);
    setResponseSentence("");
    setCurrentIdx(0);
    try {
      const res = await apiRequest<ReorderQuestionsPayload>("/api/reorder/questions");
      setPayload(res);
    } catch (err: any) {
      setError(err?.message || "無法載入句子重組題庫");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadQuestions();
  }, [loadQuestions]);

  const questions = payload?.questions ?? [];
  const activeQuestion = questions[currentIdx] ?? null;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeQuestion || !responseSentence.trim() || busy || submitResult) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<ReorderSubmitResult>("/api/reorder/submit", {
        method: "POST",
        body: JSON.stringify({
          question_id: activeQuestion.id,
          response: responseSentence,
        }),
      });
      setSubmitResult(res);
      if (res.is_correct) {
        setStreak((s) => s + 1);
        playSfx("success");
        if (res.wheel_awarded || !res.already_rewarded) {
          confetti({ particleCount: 70, spread: 75, origin: { y: 0.65 } });
        }
      } else {
        setStreak(0);
        playSfx("mineAlarm");
      }
      setPayload((prev) =>
        prev
          ? {
              ...prev,
              questions: prev.questions.map((q) =>
                q.id === activeQuestion.id
                  ? { ...q, already_solved: q.already_solved || res.is_correct }
                  : q
              ),
              stats: {
                ...prev.stats,
                solved_count: res.solved_count,
                total_coins_earned: prev.stats.total_coins_earned + res.coins_awarded,
                total_shop_points_earned:
                  prev.stats.total_shop_points_earned + res.shop_points_awarded,
                next_wheel_remaining: res.next_wheel_remaining,
              },
            }
          : prev
      );
      await onSyncNeeded();
    } catch (err: any) {
      setError(err?.message || "送出句子重組答案失敗");
    } finally {
      setBusy(false);
    }
  };

  const handleSelectQuestion = (idx: number) => {
    setCurrentIdx(idx);
    setResponseSentence("");
    setSubmitResult(null);
    setError(null);
  };

  const handleNext = () => {
    if (currentIdx < questions.length - 1) {
      handleSelectQuestion(currentIdx + 1);
    } else {
      void loadQuestions();
    }
  };

  const stats = payload?.stats;

  return (
    <section className="arena-section">
      <div className="section-hero glass-panel hero-reorder">
        <div>
          <span className="hero-eyebrow">SENTENCE ARCHITECT // SYNTAX PUZZLE LAB</span>
          <h1>🧩 句子重組挑戰館</h1>
          <p>
            題庫與 CCSS 主站即時連線！依序點選打亂的英文詞彙與片語，拼出正確文法句型。每首次答對 1 題即獲{" "}
            <strong>+20 遊戲幣</strong> 與 <strong>+10 商店積分</strong>，每連續完成 3 題額外送{" "}
            <strong>1 次免費轉盤</strong>！
          </p>
        </div>

        <div className="hero-action-cluster">
          <div className="hero-kpis">
            <div className="hero-kpi">
              <small>已通關題數</small>
              <strong>
                {stats?.solved_count ?? 0} / {stats?.total_published ?? 0}
              </strong>
            </div>
            <div className="hero-kpi">
              <small>距離免費轉盤</small>
              <strong>還差 {stats?.next_wheel_remaining ?? 3} 題</strong>
            </div>
          </div>
          {streak > 0 && (
            <div className="reorder-streak-pill">
              <Flame size={16} />
              連對 {streak} 題！
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="alert-banner alert-error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="glass-panel loading-card inline-loader">
          <Loader2 size={24} className="spin-fast" />
          <span>正在從共有題庫抽取句子重組題目...</span>
        </div>
      ) : questions.length === 0 ? (
        <div className="glass-panel empty-state-card">
          <Puzzle size={42} />
          <h3>目前尚無可用的句子重組題目</h3>
          <p>
            請老師在 CCSS 主站題庫新增「句子重組」題型或匯入 JSON 題庫後，再回來挑戰！
          </p>
          <button type="button" className="btn btn-primary" onClick={() => void loadQuestions()}>
            <RefreshCw size={16} />
            重新檢查題庫
          </button>
        </div>
      ) : (
        <div className="glass-panel reorder-stage-card">
          <div className="reorder-stage-top">
            <div className="reorder-nav-pills" role="tablist" aria-label="本輪題號切換">
              {questions.map((q, idx) => (
                <button
                  key={q.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === currentIdx}
                  className={`reorder-num-pill ${idx === currentIdx ? "active" : ""} ${
                    q.already_solved ? "is-solved" : ""
                  }`}
                  onClick={() => handleSelectQuestion(idx)}
                  title={q.already_solved ? "已通關" : `第 ${idx + 1} 題`}
                >
                  {idx + 1}
                  {q.already_solved && <span className="pill-done-dot" aria-hidden="true" />}
                </button>
              ))}
            </div>

            <div className="reorder-stage-controls">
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
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void loadQuestions()}
                disabled={busy}
              >
                <RefreshCw size={15} />
                換新題組
              </button>
            </div>
          </div>

          {activeQuestion && (
            <div className={`reorder-question-body scale-${fontScale}`}>
              <div className="reorder-meta-row">
                <span className="meta-pill">題庫：{activeQuestion.bank_name}</span>
                <span className="meta-pill">分類：{activeQuestion.category}</span>
                <span className="meta-pill">難度：{activeQuestion.difficulty}</span>
                {activeQuestion.already_solved && (
                  <span className="meta-pill is-cleared">✓ 已領過過關獎勵</span>
                )}
              </div>

              <div className="battle-prompt">
                {activeQuestion.prompt}
              </div>

              <form onSubmit={handleSubmit}>
                <SentenceBuilderWidget
                  tokens={activeQuestion.tokens}
                  value={responseSentence}
                  onChange={setResponseSentence}
                  disabled={busy || Boolean(submitResult)}
                />

                {!submitResult && (
                  <div className="reorder-submit-row">
                    <button
                      type="submit"
                      className={`btn btn-primary ${responseSentence.trim() ? "btn-ready-pulse" : ""}`}
                      disabled={busy || !responseSentence.trim()}
                    >
                      <Sparkles size={16} />
                      {busy ? "批改驗證中..." : "送出句子檢查 ✓"}
                    </button>
                  </div>
                )}
              </form>

              {submitResult && (
                <div
                  className={`reorder-result-banner ${
                    submitResult.is_correct ? "is-correct" : "is-wrong"
                  }`}
                >
                  <div className="reorder-result-head">
                    {submitResult.is_correct ? (
                      <>
                        <CheckCircle2 size={24} />
                        <div>
                          <strong>太棒了！句子重組完全正確！</strong>
                          <p>
                            {submitResult.already_rewarded
                              ? "這題已領過獎勵，依然保持好手感！"
                              : "首次答對獎勵已即時同步至你的共用錢包！"}
                          </p>
                        </div>
                      </>
                    ) : (
                      <>
                        <XCircle size={24} />
                        <div>
                          <strong>還差一點點！順序可以再調整看看</strong>
                          <p>下方是標準句子答案，看完後可點「再試一次」或前往下一題。</p>
                        </div>
                      </>
                    )}
                  </div>

                  <div className="reorder-answer-box">
                    <small>正確句子</small>
                    <p>{submitResult.answer}</p>
                    {submitResult.explanation && (
                      <div className="reorder-explanation">
                        <small>解析說明</small>
                        <p>{submitResult.explanation}</p>
                      </div>
                    )}
                  </div>

                  {(submitResult.coins_awarded > 0 ||
                    submitResult.shop_points_awarded > 0 ||
                    submitResult.wheel_awarded) && (
                    <div className="reorder-reward-chips">
                      {submitResult.coins_awarded > 0 && (
                        <span className="reward-chip">
                          <Coins size={15} />+{submitResult.coins_awarded} 遊戲幣
                        </span>
                      )}
                      {submitResult.shop_points_awarded > 0 && (
                        <span className="reward-chip">
                          <ShoppingBag size={15} />+{submitResult.shop_points_awarded} 商店積分
                        </span>
                      )}
                      {submitResult.wheel_awarded && (
                        <span className="reward-chip is-wheel">
                          <Disc3 size={15} />
                          達成 5 題里程碑！+1 免費轉盤
                        </span>
                      )}
                    </div>
                  )}

                  <div className="reorder-result-actions">
                    {!submitResult.is_correct && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => {
                          setSubmitResult(null);
                          setResponseSentence("");
                        }}
                      >
                        <RefreshCw size={15} />
                        重新排列這題
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={handleNext}
                    >
                      {currentIdx < questions.length - 1 ? "前往下一題" : "抽取下一組新題目"}
                      <ArrowRight size={16} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
