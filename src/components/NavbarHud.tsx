import React from "react";
import {
  ArrowLeftRight,
  Coins,
  Disc3,
  Gamepad2,
  Grid2x2,
  LogOut,
  Map,
  Moon,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  Sun,
  Swords,
} from "lucide-react";
import { resolveCcssMainUrl } from "../api";
import type { GameBootstrapData, GameTab, GameUser } from "../types";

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
}

const NAV_ITEMS: Array<{ id: GameTab; label: string; shortLabel: string; icon: React.ReactNode }> = [
  { id: "battle", label: "英語對戰", shortLabel: "對戰", icon: <Swords size={18} /> },
  { id: "grid", label: "25 宮格", shortLabel: "25宮格", icon: <Grid2x2 size={18} /> },
  { id: "city", label: "Word City", shortLabel: "領土戰", icon: <Map size={18} /> },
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
}) => {
  const mainUrl = resolveCcssMainUrl();
  const totalFreeSpins =
    (data?.free_wheel_count ?? 0) + (data?.grid_reward_spins ?? 0);

  return (
    <>
      <header className="top-hud glass-panel">
        <div className="hud-brand-group">
          <div className="hud-logo">
            <Gamepad2 size={22} />
          </div>
          <div>
            <div className="hud-title-row">
              <strong>CCSS_Game 競技場</strong>
              <span className="user-badge">{user.display_name || user.username}</span>
            </div>
            <p className="hud-sub">與 CCSS 主站共享積分與獎勵庫</p>
          </div>
        </div>

        <nav className="desktop-tab-nav" aria-label="遊戲模式切換">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-tab-btn ${activeTab === item.id ? "active" : ""}`}
              onClick={() => onSelectTab(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="hud-stats-actions">
          <div className="wallet-pills" aria-label="同步積分面板">
            <div className="stat-pill pill-wallet" title="遊戲錢包代幣（Word City / 道具使用）">
              <Coins size={15} />
              <span className="pill-label">遊戲幣</span>
              <strong>{data?.wallet_balance ?? 0}</strong>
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
            <a
              href={`${mainUrl}/?tab=games`}
              className="btn btn-wheel-link"
              title="前往 CCSS 本站抽積分轉盤（使用你贏得的免費轉盤）"
            >
              <Disc3 size={16} className={totalFreeSpins > 0 ? "spin-slow" : ""} />
              <span>回主站轉盤</span>
              {totalFreeSpins > 0 && (
                <span className="free-spin-chip">{totalFreeSpins} 免費</span>
              )}
            </a>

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

      <nav className="mobile-primary-nav" aria-label="手機版遊戲導覽">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`mobile-nav-btn ${activeTab === item.id ? "active" : ""}`}
            onClick={() => onSelectTab(item.id)}
          >
            {item.icon}
            <span>{item.shortLabel}</span>
          </button>
        ))}
        <a href={`${mainUrl}/?tab=games`} className="mobile-nav-btn mobile-nav-wheel">
          <ArrowLeftRight size={18} />
          <span>主站轉盤{totalFreeSpins > 0 ? `(${totalFreeSpins})` : ""}</span>
        </a>
      </nav>
    </>
  );
};
