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
    kind: "遊戲限定角色",
    icon: "🧚",
    description: "完成句子重組挑戰，點亮你的第一位競技場夥伴。",
  },
  {
    achievementId: "boss-5",
    name: "夜獵者徽章",
    kind: "討伐徽章",
    icon: "🌙",
    description: "擊敗 5 次 AI 魔王，證明你能在壓力下穩定應戰。",
  },
  {
    achievementId: "badge-10",
    name: "森林守護者・青羽",
    kind: "遊戲限定角色",
    icon: "🦜",
    description: "收藏 10 枚台灣動物徽章，召喚森林中的知識守護者。",
  },
  {
    achievementId: "city-15",
    name: "城市拓荒徽章",
    kind: "領土徽章",
    icon: "🏙️",
    description: "在 Word City 擁有 15 格領地，成為真正的城市開拓者。",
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
        <div className="hero-copy">
          <span className="eyebrow">ARENA EXCLUSIVES · 遊戲成就收藏</span>
          <h1>解鎖你的專屬角色與徽章</h1>
          <p>完成遊戲挑戰即可解鎖，只能透過 CCSS_Game 的實際遊戲進度取得。</p>
        </div>
        <div className="unlocks-total">
          <Award size={22} />
          <strong>{unlockedCount} / {GAME_UNLOCKS.length}</strong>
          <span>已解鎖</span>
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
              <p>{item.description}</p>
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
              <span className="unlock-status">{unlocked ? "已解鎖 · 遊戲限定收藏" : "繼續遊玩以解鎖"}</span>
            </article>
          );
        })}
      </div>
    </section>
  );
};
