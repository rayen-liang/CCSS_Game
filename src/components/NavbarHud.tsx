import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  BookOpenCheck,
  Coins,
  Disc3,
  Grid2x2,
  Home,
  LogOut,
  Map,
  Moon,
  Puzzle,
  RefreshCw,
  ShoppingBag,
  Skull,
  Sparkles,
  Sun,
  Swords,
  Volume2,
  VolumeX,
} from "lucide-react";
import { resolveCcssMainUrl } from "../api";
import type { GameBootstrapData, GameTab, GameUser } from "../types";
import { getCcssLevel, LevelAvatar } from "../utils/ccssLevel";
import { BouncingLogo } from "./BouncingLogo";

interface NavbarHudProps {
  user: GameUser;
  data: GameBootstrapData | null;
  activeTab: GameTab;
  onSelectTab: (tab: GameTab) => void;
  onRefresh: () => void;
  refreshing: boolean;
  onLogout: () => void;
  themeMode: "dark" | "light";
  onToggleTheme: () => void;
  soundMuted: boolean;
  onToggleSound: () => void;
}

const NAV_ITEMS: Array<{
  id: GameTab;
  label: string;
  shortLabel: string;
  caption: string;
  icon: React.ReactNode;
}> = [
  { id: "home", label: "遊戲首頁", shortLabel: "首頁", caption: "大廳總覽", icon: <Home size={18} /> },
  { id: "battle", label: "英語對戰", shortLabel: "對戰", caption: "5回合 PK", icon: <Swords size={18} /> },
  { id: "grid", label: "25 宮格", shortLabel: "宮格", caption: "連線奪寶", icon: <Grid2x2 size={18} /> },
  { id: "city", label: "Word City", shortLabel: "領土", caption: "六角戰略", icon: <Map size={18} /> },
  { id: "reorder", label: "句子重組", shortLabel: "重組", caption: "句型拼圖", icon: <Puzzle size={18} /> },
  { id: "worldboss", label: "暗夜魔王", shortLabel: "魔王", caption: "19:00 共戰", icon: <Skull size={18} /> },
  { id: "shop", label: "遊戲商店", shortLabel: "商店", caption: "購買道具", icon: <ShoppingBag size={18} /> },
  { id: "mistakes", label: "我的錯題", shortLabel: "錯題", caption: "整理複習", icon: <BookOpenCheck size={18} /> },
  { id: "wheel", label: "幸運轉盤", shortLabel: "轉盤", caption: "抽獎勵", icon: <Disc3 size={18} /> },
];

export const NavbarHud: React.FC<NavbarHudProps> = ({
  user,
  data,
  activeTab,
  onSelectTab,
  onRefresh,
  refreshing,
  onLogout,
  themeMode,
  onToggleTheme,
  soundMuted,
  onToggleSound,
}) => {
  const mainUrl = resolveCcssMainUrl();
  const totalFreeSpins = data?.free_wheel_count ?? 0;
  const wrongCount = data?.wrong_questions_count ?? 0;
  const levelInfo = getCcssLevel(data?.system_score ?? 0);

  const prevWalletRef = useRef<number | null>(null);
  const [walletDelta, setWalletDelta] = useState<number>(0);

  useEffect(() => {
    if (data?.wallet_balance == null) return;
    if (prevWalletRef.current !== null && prevWalletRef.current !== data.wallet_balance) {
      const diff = data.wallet_balance - prevWalletRef.current;
      setWalletDelta(diff);
      const timer = window.setTimeout(() => setWalletDelta(0), 2200);
      prevWalletRef.current = data.wallet_balance;
      return () => window.clearTimeout(timer);
    }
    prevWalletRef.current = data.wallet_balance;
  }, [data?.wallet_balance]);

  return (
    <>
      <header className="top-hud glass-panel">
        <div className="hud-brand-group">
          <BouncingLogo
            size="md"
            onClick={() => onSelectTab("home")}
            title="回到 CCSS_Game 首頁"
          />
          <LevelAvatar score={data?.system_score ?? 0} size="sm" />
          <div>
            <div className="hud-title-row">
              <strong>CCSS_Game 競技場</strong>
              <span className="user-badge">{user.display_name || user.username}</span>
              <span className="level-title-chip" title={`本站 LV.${levelInfo.lv} ${levelInfo.title}`}>
                {levelInfo.title}
              </span>
            </div>
            <p className="hud-sub">已同步 CCSS 本站頭像（LV.{levelInfo.lv}）與積分獎勵庫</p>
          </div>
        </div>

        <nav className="desktop-tab-nav" aria-label="遊戲模式切換">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-tab-btn tone-${item.id} ${activeTab === item.id ? "active" : ""}`}
              onClick={() => onSelectTab(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.id === "wheel" && totalFreeSpins > 0 && (
                <span className="free-spin-chip">{totalFreeSpins}</span>
              )}
              {item.id === "mistakes" && wrongCount > 0 && (
                <span className="free-spin-chip">{wrongCount}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="hud-stats-actions">
          <div className="wallet-pills" aria-label="同步積分面板">
            <div
              className={`stat-pill pill-wallet ${walletDelta !== 0 ? "is-pulsing" : ""}`}
              title="遊戲錢包代幣（Word City / 25 宮格共用）"
            >
              <Coins size={15} />
              <span className="pill-label">遊戲幣</span>
              <strong>{data?.wallet_balance ?? 0}</strong>
              {walletDelta !== 0 && (
                <span className={`delta-float ${walletDelta > 0 ? "is-up" : "is-down"}`}>
                  {walletDelta > 0 ? `+${walletDelta}` : walletDelta}
                </span>
              )}
            </div>
            <div className="stat-pill pill-system" title="CCSS 本站系統總積分">
              <Sparkles size={15} />
              <span className="pill-label">系統積分</span>
              <strong>{data?.system_score ?? 0}</strong>
            </div>
            <div className="stat-pill pill-shop" title="CCSS 本站商店餘額">
              <ShoppingBag size={15} />
              <span className="pill-label">商店餘額</span>
              <strong>{data?.shop_balance ?? 0}</strong>
            </div>
          </div>

          <div className="hud-action-buttons">
            <button
              type="button"
              className="btn btn-wheel-link"
              onClick={() => onSelectTab("wheel")}
              title="直接在本站開啟幸運轉盤（使用對戰／25宮格免費次數）"
            >
              <Disc3 size={16} className={totalFreeSpins > 0 ? "spin-slow" : ""} />
              <span>幸運轉盤</span>
              {totalFreeSpins > 0 && (
                <span className="free-spin-chip">{totalFreeSpins} 免費</span>
              )}
            </button>

            <a
              href={`${mainUrl}/?tab=games`}
              className="btn btn-secondary btn-sm"
              title="返回 CCSS 本站"
            >
              <ArrowLeftRight size={15} />
              <span>回主站</span>
            </a>

            <button
              type="button"
              className="btn btn-icon"
              onClick={onToggleSound}
              title={soundMuted ? "開啟競技場音效" : "靜音競技場音效"}
              aria-label={soundMuted ? "開啟音效" : "靜音音效"}
            >
              {soundMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </button>

            <button
              type="button"
              className="btn btn-icon"
              onClick={onRefresh}
              disabled={refreshing}
              title="重新同步資料"
            >
              <RefreshCw size={16} className={refreshing ? "spin-fast" : ""} />
            </button>

            <button
              type="button"
              className="btn btn-icon"
              onClick={onToggleTheme}
              title={themeMode === "dark" ? "切換淺色模式" : "切換深色模式"}
            >
              {themeMode === "dark" ? <Sun size={16} /> : <Moon size={16} />}
            </button>

            <button
              type="button"
              className="btn btn-icon btn-danger-ghost"
              onClick={onLogout}
              title="登出競技場"
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </header>

      <nav className="mobile-primary-nav mobile-nav-scroll" aria-label="手機版遊戲導覽">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`mobile-nav-btn ${activeTab === item.id ? "active" : ""}`}
            onClick={() => onSelectTab(item.id)}
          >
            {item.icon}
            <span>
              {item.shortLabel}
              {item.id === "wheel" && totalFreeSpins > 0 ? `(${totalFreeSpins})` : ""}
              {item.id === "mistakes" && wrongCount > 0 ? `(${wrongCount})` : ""}
            </span>
          </button>
        ))}
        <a href={`${mainUrl}/?tab=games`} className="mobile-nav-btn mobile-nav-wheel">
          <ArrowLeftRight size={18} />
          <span>回主站</span>
        </a>
      </nav>
    </>
  );
};
