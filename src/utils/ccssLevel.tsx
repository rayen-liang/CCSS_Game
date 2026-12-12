import React from "react";

export interface CcssLevelDef {
  lv: number;
  minScore: number;
  title: string;
  avatar: string;
  tier: number;
}

// Mirrors CCSS main site 20-level unlocked avatar progression 1:1
export const CCSS_LEVELS: CcssLevelDef[] = [
  { lv: 1, minScore: 0, title: "見習蛋蛋", avatar: "🥚", tier: 1 },
  { lv: 2, minScore: 50, title: "破殼新芽", avatar: "🐣", tier: 1 },
  { lv: 3, minScore: 120, title: "文字探索者", avatar: "🐥", tier: 1 },
  { lv: 4, minScore: 220, title: "機智幼狐", avatar: "🦊", tier: 1 },
  { lv: 5, minScore: 360, title: "博學貓頭鷹", avatar: "🦉", tier: 2 },
  { lv: 6, minScore: 550, title: "破譯靈貓", avatar: "🐱", tier: 2 },
  { lv: 7, minScore: 800, title: "語法獵隼", avatar: "🦅", tier: 2 },
  { lv: 8, minScore: 1120, title: "星圖領航員", avatar: "🧭", tier: 2 },
  { lv: 9, minScore: 1520, title: "字彙魔導師", avatar: "🧙", tier: 3 },
  { lv: 10, minScore: 2020, title: "銀羽守護騎士", avatar: "🛡️", tier: 3 },
  { lv: 11, minScore: 2650, title: "邏輯鍊金術士", avatar: "⚗️", tier: 3 },
  { lv: 12, minScore: 3450, title: "極光獨角獸", avatar: "🦄", tier: 3 },
  { lv: 13, minScore: 4450, title: "雷霆獅子王", avatar: "🦁", tier: 4 },
  { lv: 14, minScore: 5750, title: "蒼穹翔龍", avatar: "🐉", tier: 4 },
  { lv: 15, minScore: 7350, title: "星辰大先知", avatar: "🔮", tier: 4 },
  { lv: 16, minScore: 9350, title: "烈焰鳳凰", avatar: "🔥", tier: 4 },
  { lv: 17, minScore: 11800, title: "銀河艦隊指揮", avatar: "🛸", tier: 5 },
  { lv: 18, minScore: 15000, title: "雷電大宗師", avatar: "⚡", tier: 5 },
  { lv: 19, minScore: 19200, title: "神殿海皇戟", avatar: "🔱", tier: 5 },
  { lv: 20, minScore: 25000, title: "CCSS 傳奇創世神", avatar: "👑", tier: 6 },
];

export interface CcssLevelInfo extends CcssLevelDef {
  score: number;
  next: CcssLevelDef | null;
  toNext: number;
}

export function getCcssLevel(score: number | null | undefined): CcssLevelInfo {
  const numeric = Math.max(0, Number(score || 0));
  let current = CCSS_LEVELS[0];
  for (const level of CCSS_LEVELS) {
    if (numeric >= level.minScore) current = level;
    else break;
  }
  const next = CCSS_LEVELS[current.lv] || null;
  return {
    ...current,
    score: numeric,
    next,
    toNext: next ? Math.max(0, next.minScore - numeric) : 0,
  };
}

interface LevelAvatarProps {
  score: number | null | undefined;
  size?: "xs" | "sm" | "md" | "lg";
  showLv?: boolean;
}

export const LevelAvatar: React.FC<LevelAvatarProps> = ({
  score,
  size = "sm",
  showLv = true,
}) => {
  const info = getCcssLevel(score);
  return (
    <span
      className={`ccss-avatar ccss-avatar--tier-${info.tier} ccss-avatar--${size}`}
      title={`本站解鎖頭像：LV.${info.lv} ${info.title}（${info.score.toLocaleString()} 分）`}
      aria-label={`LV.${info.lv} ${info.title}`}
    >
      <span className="ccss-avatar__ring" aria-hidden="true" />
      <span className="ccss-avatar__inner" aria-hidden="true">
        {info.avatar}
      </span>
      {showLv && <span className="ccss-avatar__lv">LV.{info.lv}</span>}
    </span>
  );
};
