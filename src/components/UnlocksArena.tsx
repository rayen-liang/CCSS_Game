import React from "react";
import { Award, LockKeyhole, Sparkles } from "lucide-react";
import type { GameBootstrapData } from "../types";

interface UnlocksArenaProps {
  data: GameBootstrapData;
}

const GAME_UNLOCKS = [
  {
    achievementId: "sentence-10",
    name: "句型星靈・露米",
    kind: "角色",
    icon: "🧚",
  },
  {
    achievementId: "boss-5",
    name: "夜獵者徽章",
    kind: "徽章",
    icon: "🌙",
  },
  {
    achievementId: "badge-10",
    name: "森林守護者・青羽",
    kind: "角色",
    icon: "🦜",
  },
  {
    achievementId: "city-15",
    name: "城市拓荒徽章",
    kind: "徽章",
    icon: "🏙️",
  },
] as const;

export const UnlocksArena: React.FC<UnlocksArenaProps> = ({ data }) => {
  const achievements = data.achievements ?? [];
  const unlockedCount = GAME_UNLOCKS.filter((item) =>
    achievements.some((achievement) => achievement.id === item.achievementId && achievement.unlocked)
  ).length;

  return (
    <section className="game-section page-enter unlocks-arena">
      <div className="section-hero glass-panel unlocks-hero">
        <h1>專屬收藏</h1>
        <div className="unlocks-total" aria-label={`已解鎖 ${unlockedCount} / ${GAME_UNLOCKS.length}`}>
          <Award size={22} />
          <strong>{unlockedCount} / {GAME_UNLOCKS.length}</strong>
        </div>
      </div>

      <div className="unlocks-grid">
        {GAME_UNLOCKS.map((item) => {
          const achievement = achievements.find((entry) => entry.id === item.achievementId);
          const progress = achievement?.progress ?? 0;
          const target = achievement?.target ?? 1;
          const unlocked = achievement?.unlocked ?? false;
          const progressPercent = Math.min(100, (progress / target) * 100);

          return (
            <article
              key={item.achievementId}
              className={`glass-panel unlock-card ${unlocked ? "is-unlocked" : "is-locked"}`}
            >
              <div className="unlock-card-topline">
                <span className="unlock-kind">{item.kind}</span>
                {unlocked ? <Sparkles size={17} /> : <LockKeyhole size={16} />}
              </div>
              <div className="unlock-art" aria-hidden="true">{item.icon}</div>
              <h2>{unlocked ? item.name : "尚未解鎖"}</h2>
              <div className="unlock-progress-meta">
                <span>{achievement?.name ?? "遊戲成就"}</span>
                <strong>{Math.min(progress, target)} / {target}</strong>
              </div>
              <div
                className="unlock-progress"
                role="progressbar"
                aria-label={`${achievement?.name ?? "遊戲成就"}解鎖進度`}
                aria-valuemin={0}
                aria-valuemax={target}
                aria-valuenow={Math.min(progress, target)}
              >
                <i style={{ width: `${progressPercent}%` }} />
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
};
