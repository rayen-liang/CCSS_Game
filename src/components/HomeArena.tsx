import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  BookOpenCheck,
  Clock,
  Coins,
  Disc3,
  Grid2x2,
  Map as MapIcon,
  PackageCheck,
  Puzzle,
  Shield,
  ShoppingBag,
  Skull,
  Sparkles,
  Swords,
  Zap,
} from "lucide-react";
import { formatClockCountdown } from "../api";
import type { GameBootstrapData, GameTab, GameUser } from "../types";
import { getCcssLevel, LevelAvatar } from "../utils/ccssLevel";
import { BouncingLogo } from "./BouncingLogo";

interface HomeArenaProps {
  user: GameUser;
  data: GameBootstrapData;
  onSelectTab: (tab: GameTab) => void;
  onSyncNeeded: () => Promise<void> | void;
}

const INVENTORY_LABELS: Array<{ key: string; icon: string; name: string; targetTab: GameTab }> = [
  { key: "world_boss_revive", icon: "🛡️", name: "免死金牌", targetTab: "worldboss" },
  { key: "world_boss_max_dmg", icon: "⚡", name: "最大傷害", targetTab: "worldboss" },
  { key: "world_boss_summon", icon: "🕯️", name: "無限召喚卷", targetTab: "worldboss" },
  { key: "battle_pass", icon: "⏭️", name: "對戰 Pass", targetTab: "battle" },
  { key: "grid_free_fill", icon: "🎫", name: "宮格免扣券", targetTab: "grid" },
  { key: "word_city_detector", icon: "📡", name: "地雷探測器", targetTab: "city" },
  { key: "wheel_spin", icon: "🎡", name: "商店轉盤券", targetTab: "shop" },
];

export const HomeArena: React.FC<HomeArenaProps> = ({
  user,
  data,
  onSelectTab,
  onSyncNeeded,
}) => {
  const levelInfo = getCcssLevel(data.system_score ?? 0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const wbSummary = data.world_boss_summary;

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const inventoryCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of data.purchases || []) {
      if (p.status === "inventory") {
        map.set(p.product_key, (map.get(p.product_key) ?? 0) + 1);
      }
    }
    return map;
  }, [data.purchases]);

  const spot = wbSummary?.spotlight_raid ?? null;
  const spotStatus = spot?.status || wbSummary?.daily_phase || "upcoming";
  const spotOpensMs = spot ? new Date(spot.opens_at).getTime() : 0;
  const spotEndsMs = spot ? new Date(spot.ends_at).getTime() : 0;
  const nextDailyMs = wbSummary?.next_daily_open_at
    ? new Date(wbSummary.next_daily_open_at).getTime()
    : nowMs + (wbSummary?.ms_until_daily_open ?? 0);

  const isSummoning = spotStatus === "summoning" && nowMs < spotOpensMs;
  const isActive =
    (spotStatus === "active" || (spotStatus === "summoning" && nowMs >= spotOpensMs)) &&
    nowMs < spotEndsMs;
  const isDefeated = spotStatus === "defeated";
  const bossImage = wbSummary?.boss_image || "/world-boss-krampus.jpg";
  const bossElement =
    bossImage.includes("nox") ? "shadow"
    : bossImage.includes("volt") ? "storm"
    : bossImage.includes("cinder") ? "fire"
    : bossImage.includes("tempest") ? "wind"
    : bossImage.includes("tide") ? "water"
    : bossImage.includes("ygg") ? "nature"
    : "dark";

  const countdownMs = isSummoning
    ? Math.max(0, spotOpensMs - nowMs)
    : isActive
      ? Math.max(0, spotEndsMs - nowMs)
      : Math.max(0, nextDailyMs - nowMs);

  const hpPct = spot
    ? Math.max(0, Math.min(100, (spot.current_hp / Math.max(1, spot.max_hp)) * 100))
    : 100;

  const currentBoard = data.boards?.[data.boards.length - 1];
  const openBattleCount = data.open_battles?.length ?? 0;
  const wheelTickets = inventoryCounts.get("wheel_spin") ?? 0;
  const dailyQuestionCount = data.daily_question_count ?? 0;
  const dailyTarget = 10;
  const dailyProgress = Math.min(100, (dailyQuestionCount / dailyTarget) * 100);

  const gameCards: Array<{
    tab: GameTab;
    icon: React.ReactNode;
    emoji: string;
    title: string;
    subtitle: string;
    badge: string;
    accentClass: string;
  }> = [
    {
      tab: "worldboss",
      emoji: "👹",
      icon: <Skull size={20} />,
      title: "暗夜魔王討伐戰",
      subtitle: isSummoning
        ? `召喚倒數 ${formatClockCountdown(countdownMs)}`
        : isActive
          ? `共戰進行中 · 剩餘 ${formatClockCountdown(countdownMs)}`
          : `每晚 19:00 開戰 · 倒數 ${formatClockCountdown(countdownMs)}`,
      badge: isActive || isSummoning ? "HOT · 討伐進行" : "30,000 HP 共戰",
      accentClass: "arena-home-tile--boss",
    },
    {
      tab: "shop",
      emoji: "🛍️",
      icon: <ShoppingBag size={20} />,
      title: "遊戲專用商店",
      subtitle: "免死金牌 / 最大傷害 / 無限召喚卷 / 各遊戲道具",
      badge: `商店積分 ${data.shop_balance.toLocaleString()}`,
      accentClass: "arena-home-tile--shop",
    },
    {
      tab: "mistakes",
      emoji: "📒",
      icon: <BookOpenCheck size={20} />,
      title: "我的遊戲錯題",
      subtitle: "自動整理對戰、地雷、句子重組與暗夜魔王答錯題目",
      badge: (data.wrong_questions_count ?? 0) > 0 ? `${data.wrong_questions_count} 題待訂正` : "已全部訂正",
      accentClass: "arena-home-tile--mistakes",
    },
    {
      tab: "battle",
      emoji: "⚔️",
      icon: <Swords size={20} />,
      title: "英語對戰",
      subtitle: "4 大 AI Boss 挑戰或真人各自計時公平對決",
      badge: openBattleCount > 0 ? `${openBattleCount} 間待對戰` : "單人 Boss / PK",
      accentClass: "arena-home-tile--battle",
    },
    {
      tab: "city",
      emoji: "🏙️",
      icon: <MapIcon size={20} />,
      title: "Word City 六角領土",
      subtitle: "全螢幕領土戰 · 自由設定地雷複習題庫",
      badge: `${data.city?.tiles?.length ?? 0} 格領地`,
      accentClass: "arena-home-tile--city",
    },
    {
      tab: "grid",
      emoji: "🟦",
      icon: <Grid2x2 size={20} />,
      title: "25 宮格共筆",
      subtitle: `第 ${currentBoard?.round_number ?? 1} 輪全服共戰 · 已連線 ${currentBoard?.completed_lines ?? 0} 條`,
      badge: `今日已用 ${data.grid_used_today ?? 0} 次`,
      accentClass: "arena-home-tile--grid",
    },
    {
      tab: "reorder",
      emoji: "🧩",
      icon: <Puzzle size={20} />,
      title: "句子重組特訓",
      subtitle: "拖點字卡拼出正確英文句子，連對送轉盤",
      badge: "句型拼圖挑戰",
      accentClass: "arena-home-tile--reorder",
    },
    {
      tab: "wheel",
      emoji: "🎡",
      icon: <Disc3 size={20} />,
      title: "幸運積分轉盤",
      subtitle: "免費轉盤抽 20 種台灣特有種動物徽章與積分",
      badge: `免費 ${(data.free_wheel_count ?? 0) + wheelTickets} 次`,
      accentClass: "arena-home-tile--wheel",
    },
  ];

  return (
    <div className="arena-section home-arena">
      {/* Welcome / Player Identity Card */}
      <section className="glass-panel home-hero-card">
        <div className="home-hero-identity">
          <LevelAvatar score={data.system_score ?? 0} size="lg" />
          <div>
            <div className="home-hero-badges">
              <BouncingLogo size="sm" title="CCSS 英文學習競技場" />
              <span className="pill-chip pill-chip--primary">
                LV.{levelInfo.lv} {levelInfo.title}
              </span>
              <span className="pill-chip">已收藏 {data.owned_animal_badges?.length ?? 0} / 20 台灣徽章</span>
            </div>
            <h1>歡迎來到 CCSS_Game 競技場，{user.display_name || user.username}！</h1>
            <p className="muted">
              這裡整合所有英語遊戲、專屬遊戲商店與暗夜魔王全服共戰。每場勝利賺取的系統積分、商店積分與動物徽章皆與主站即時互通。
            </p>
            <div className="home-xp-bar-wrap">
              <div className="home-xp-bar-head">
                <span>主站等級進度（系統積分 {data.system_score.toLocaleString()}）</span>
                <span>
                  {levelInfo.next
                    ? `距離 LV.${levelInfo.next.lv}（${levelInfo.next.title}）還差 ${levelInfo.toNext.toLocaleString()} 分`
                    : "已達最高傳說等級 MAX"}
                </span>
              </div>
              <div className="home-xp-bar">
                <div
                  className="home-xp-fill"
                  style={{
                    width: `${
                      levelInfo.next
                        ? Math.min(
                            100,
                            Math.max(
                              0,
                              ((levelInfo.score - levelInfo.minScore) /
                                Math.max(1, levelInfo.next.minScore - levelInfo.minScore)) *
                                100
                            )
                          )
                        : 100
                    }%`,
                  }}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="home-balances-grid">
          <div className="home-balance-tile">
            <span className="home-balance-label"><Sparkles size={15} /> 系統積分</span>
            <strong>{data.system_score.toLocaleString()}</strong>
            <small>答題學習與升級的主要積分</small>
          </div>
          <div className="home-balance-tile home-balance-tile--shop">
            <span className="home-balance-label"><ShoppingBag size={15} /> 商店積分</span>
            <strong>{data.shop_balance.toLocaleString()}</strong>
            <small>唯一道具貨幣，購買魔王與戰術道具</small>
          </div>
        </div>
      </section>

      <section className="glass-panel home-daily-mission">
        <div>
          <span className="pill-chip pill-chip--primary">今日學習任務</span>
          <h2>完成 10 題英語練習</h2>
          <p className="muted">
            今日已完成 <strong>{dailyQuestionCount}</strong> 題，進度達成可解鎖連續學習獎勵。
          </p>
        </div>
        <div className="home-daily-mission-progress">
          <strong>{dailyQuestionCount} / {dailyTarget}</strong>
          <div className="home-xp-bar">
            <div className="home-xp-fill" style={{ width: `${dailyProgress}%` }} />
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => onSelectTab(dailyQuestionCount < dailyTarget ? "reorder" : "wheel")}
          >
            {dailyQuestionCount < dailyTarget ? "開始做題" : "領取轉盤獎勵"}
          </button>
        </div>
      </section>

      {/* Live World Boss Spotlight */}
      <section className={`glass-panel home-boss-spotlight boss-element-${bossElement} ${isSummoning || isActive ? "is-live" : ""}`}>
        <div className="home-boss-portrait-col">
          <img
            src={bossImage}
            alt={spot?.boss_name || "暗夜魔角・坎卜斯"}
            className="home-boss-img"
          />
          <span className={`home-boss-state-tag ${isSummoning ? "is-summoning" : isActive ? "is-active" : ""}`}>
            {isSummoning
              ? "🕯️ 召喚倒數中"
              : isActive
                ? "🔥 討伐開戰中"
                : isDefeated
                  ? "👑 已被擊敗"
                  : "⏰ 今晚 19:00"}
          </span>
        </div>

        <div className="home-boss-copy">
          <div className="home-boss-title-row">
            <h2>
              {spot?.raid_kind === "summoned"
                ? `🕯️ 特別召喚討伐戰：${spot.boss_name}`
                : `👹 每日暗夜魔王討伐：${spot?.boss_name || "暗夜魔角・坎卜斯 (Krampus)"}`}
            </h2>
            {spot?.raid_kind === "summoned" && spot.summoned_by_name && (
              <span className="pill-chip pill-chip--warn">
                由 {spot.summoned_by_name} 使用召喚卷召喚（19:00 原場仍保留）
              </span>
            )}
          </div>
          <p className="muted">
            全體同學協力削弱 30,000 HP 魔王！答題越快傷害越高（1–50 HP），每 5 分鐘魔王反擊需搶答閃避；打倒全服 +1,000 系統積分＋5 次徽章轉盤。可搭配商店「免死金牌 / 最大傷害 / 無限時召喚卷」。
          </p>

          <div className="home-boss-meter-row">
            <div className="home-boss-hp-wrap">
              <div className="home-boss-hp-head">
                <span>BOSS HP</span>
                <strong>
                  {(spot?.current_hp ?? 30000).toLocaleString()} / {(spot?.max_hp ?? 30000).toLocaleString()}
                </strong>
              </div>
              <div className="boss-hp-track">
                <div className="boss-hp-fill" style={{ width: `${hpPct}%` }} />
              </div>
            </div>

            <div className="home-boss-timer-box">
              <small>
                <Clock size={14} />{" "}
                {isSummoning
                  ? "距離降臨開戰倒數"
                  : isActive
                    ? "本場討伐剩餘時間"
                    : "距離下次 19:00 開戰"}
              </small>
              <strong>{formatClockCountdown(countdownMs)}</strong>
            </div>
          </div>

          <div className="home-boss-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onSelectTab("worldboss")}
            >
              <Skull size={16} />
              {isSummoning
                ? "前往等待 1 分鐘召喚倒數"
                : isActive
                  ? "立即進入共戰討伐"
                  : "前往暗夜魔王大廳"}
              <ArrowRight size={15} />
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => onSelectTab("shop")}
            >
              <ShoppingBag size={16} />
              購買魔王道具（免死金牌 / 最大傷害 / 召喚卷）
            </button>
          </div>
        </div>
      </section>

      {/* Inventory Strip */}
      <section className="glass-panel home-inventory-strip">
        <div className="home-strip-head">
          <div>
            <strong><PackageCheck size={16} /> 我的遊戲道具背包</strong>
            <small className="muted">與 CCSS 主站即時同步，點擊可直接前往對應分頁使用</small>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void onSyncNeeded()}
          >
            同步最新數量
          </button>
        </div>
        <div className="home-inventory-pills">
          {INVENTORY_LABELS.map((item) => {
            const count = inventoryCounts.get(item.key) ?? 0;
            return (
              <button
                key={item.key}
                type="button"
                className={`home-inv-pill ${count > 0 ? "has-stock" : ""}`}
                onClick={() => onSelectTab(item.targetTab)}
              >
                <span>{item.icon}</span>
                <span>{item.name}</span>
                <strong>×{count}</strong>
              </button>
            );
          })}
        </div>
      </section>

      {/* All Arenas Launcher Grid */}
      <section className="home-launcher-grid">
        {gameCards.map((card) => (
          <button
            key={card.tab}
            type="button"
            className={`glass-panel arena-home-tile ${card.accentClass}`}
            onClick={() => onSelectTab(card.tab)}
          >
            <div className="arena-home-tile-top">
              <span className="arena-home-tile-icon">{card.emoji}</span>
              <span className="arena-home-tile-badge">{card.badge}</span>
            </div>
            <h3>{card.title}</h3>
            <p>{card.subtitle}</p>
            <div className="arena-home-tile-foot">
              <span>點擊進入</span>
              <ArrowRight size={15} />
            </div>
          </button>
        ))}
      </section>

      <section className="glass-panel home-tips-footer">
        <div>
          <Shield size={16} />
          <span>免死金牌：可於生命歸零時復活 5 條命，或預先開啟抵銷一次扣命</span>
        </div>
        <div>
          <Zap size={16} />
          <span>最大傷害強化：啟動後下一題答對必對魔王打出滿額 50 HP</span>
        </div>
      </section>
    </div>
  );
};
