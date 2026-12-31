import React, { useEffect, useState } from "react";
import { Crown, Loader2, RefreshCw, Trophy, Medal, Swords, Skull, Puzzle, Map as MapIcon } from "lucide-react";
import { apiRequest } from "../api";
import type { GameRankingPayload, GameUser } from "../types";

interface RankingArenaProps {
  user: GameUser;
}

type Category = "overall" | "battle" | "boss" | "reorder" | "city";
type Period = "today" | "week" | "all";

const CATEGORY_ITEMS: Array<{ id: Category; label: string; icon: React.ReactNode }> = [
  { id: "overall", label: "綜合對戰", icon: <Trophy size={16} /> },
  { id: "battle", label: "英語對戰", icon: <Swords size={16} /> },
  { id: "boss", label: "魔王傷害", icon: <Skull size={16} /> },
  { id: "reorder", label: "句子重組", icon: <Puzzle size={16} /> },
  { id: "city", label: "領土統治", icon: <MapIcon size={16} /> },
];

export const RankingArena: React.FC<RankingArenaProps> = ({ user }) => {
  const [category, setCategory] = useState<Category>("overall");
  const [period, setPeriod] = useState<Period>("week");
  const [payload, setPayload] = useState<GameRankingPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadRanking = async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await apiRequest<GameRankingPayload>(
        `/api/rankings?category=${category}&period=${period}`
      );
      setPayload(next);
    } catch (err: any) {
      setError(err?.message || "無法載入排行榜");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRanking();
  }, [category, period]);

  const entries = payload?.entries ?? [];
  const topThree = entries.slice(0, 3);

  return (
    <section className="game-section page-enter ranking-arena">
      <div className="section-hero hero-ranking glass-panel">
        <div className="hero-copy">
          <span className="eyebrow">GAME LEADERBOARD · 競技榮耀榜</span>
          <h1>🏆 CCSS 專屬遊戲排名</h1>
          <p>以題目、對戰、魔王傷害與領土成果衝榜。排行榜只記錄學生的遊戲表現，不會取代主站學習積分。</p>
        </div>
        <div className="ranking-hero-metrics">
          <div className="metric-box">
            <span>我的排名</span>
            <strong>{payload?.my_entry ? `#${payload.my_entry.rank}` : "未上榜"}</strong>
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => void loadRanking()}>
            <RefreshCw size={15} className={loading ? "spin-fast" : ""} /> 更新榜單
          </button>
        </div>
      </div>

      <div className="ranking-toolbar glass-panel">
        <div className="ranking-category-row" role="tablist" aria-label="排行榜類別">
          {CATEGORY_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={category === item.id}
              className={`ranking-tab ${category === item.id ? "active" : ""}`}
              onClick={() => setCategory(item.id)}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
        <div className="ranking-period-row" role="radiogroup" aria-label="排行榜期間">
          {(["today", "week", "all"] as Period[]).map((item) => (
            <button
              key={item}
              type="button"
              role="radio"
              aria-checked={period === item}
              className={`chip-btn ${period === item ? "active" : ""}`}
              onClick={() => setPeriod(item)}
            >
              {item === "today" ? "今日" : item === "week" ? "本週" : "總榜"}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="alert-banner alert-error" role="alert">{error}</div>}

      {loading ? (
        <div className="glass-panel loading-card inline-loader">
          <Loader2 size={24} className="spin-fast" />
          <span>正在計算競技排名...</span>
        </div>
      ) : (
        <>
          {topThree.length > 0 && (
            <div className="ranking-podium">
              {[topThree[1], topThree[0], topThree[2]].map((entry, visualIndex) => {
                if (!entry) return null;
                const rank = visualIndex === 0 ? 2 : visualIndex === 1 ? 1 : 3;
                return (
                  <article
                    key={entry.student_id}
                    className={`glass-panel podium-card rank-${rank} ${entry.student_id === user.id ? "is-me" : ""}`}
                  >
                    {rank === 1 ? <Crown size={22} /> : <Medal size={20} />}
                    <span className="podium-rank">#{rank}</span>
                    <strong>{entry.display_name}</strong>
                    <b>{entry.score.toLocaleString()}</b>
                    {entry.detail && <small>{entry.detail}</small>}
                  </article>
                );
              })}
            </div>
          )}

          <div className="glass-panel ranking-table">
            <div className="ranking-table-head">
              <span>排名</span>
              <span>學生</span>
              <span>戰績分數</span>
            </div>
            {entries.length === 0 ? (
              <div className="ranking-empty">這個榜單暫時沒有資料，完成一次遊戲挑戰就能上榜！</div>
            ) : (
              entries.map((entry) => (
                <div
                  key={entry.student_id}
                  className={`ranking-row ${entry.student_id === user.id ? "is-me" : ""}`}
                >
                  <strong className="ranking-position">#{entry.rank}</strong>
                  <div className="ranking-player">
                    <span>{entry.display_name}</span>
                    {entry.detail && <small>{entry.detail}</small>}
                  </div>
                  <b>{entry.score.toLocaleString()}</b>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </section>
  );
};
