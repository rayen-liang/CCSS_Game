import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Loader2, LogOut, RefreshCw, ShieldAlert } from "lucide-react";
import { apiRequest, buildMainSsoRelinkUrl, resolveCcssMainUrl } from "./api";
import { AuthPortal } from "./components/AuthPortal";
import { BouncingLogo } from "./components/BouncingLogo";
import { NavbarHud } from "./components/NavbarHud";
import { HomeArena } from "./components/HomeArena";

const BattleArena = lazy(() => import("./components/BattleArena").then((m) => ({ default: m.BattleArena })));
const GridChallenge = lazy(() => import("./components/GridChallenge").then((m) => ({ default: m.GridChallenge })));
const MistakesArena = lazy(() => import("./components/MistakesArena").then((m) => ({ default: m.MistakesArena })));
const SentenceReorderArena = lazy(() => import("./components/SentenceReorderArena").then((m) => ({ default: m.SentenceReorderArena })));
const ShopArena = lazy(() => import("./components/ShopArena").then((m) => ({ default: m.ShopArena })));
const WheelArena = lazy(() => import("./components/WheelArena").then((m) => ({ default: m.WheelArena })));
const WordCityArena = lazy(() => import("./components/WordCityArena").then((m) => ({ default: m.WordCityArena })));
const WorldBossArena = lazy(() => import("./components/WorldBossArena").then((m) => ({ default: m.WorldBossArena })));
const RankingArena = lazy(() => import("./components/RankingArena").then((m) => ({ default: m.RankingArena })));
const UnlocksArena = lazy(() => import("./components/UnlocksArena").then((m) => ({ default: m.UnlocksArena })));
import type { GameBootstrapData, GameTab, GameUser } from "./types";
import { isSoundMuted, setSoundMuted } from "./utils/arcadeFx";

function parseInitialTab(): GameTab {
  if (window.location.pathname.replace(/\/+$/, "") === "/word-city") {
    return "city";
  }
  const params = new URLSearchParams(window.location.search);
  const tab = params.get("tab");
  if (
    tab === "home" ||
    tab === "battle" ||
    tab === "grid" ||
    tab === "city" ||
    tab === "reorder" ||
    tab === "worldboss" ||
    tab === "shop" ||
    tab === "mistakes" ||
    tab === "wheel"
    || tab === "ranking"
    || tab === "unlocks"
  ) {
    return tab;
  }
  return "home";
}

export function App() {
  const isStandaloneCityRoute =
    window.location.pathname.replace(/\/+$/, "") === "/word-city";
  const [user, setUser] = useState<GameUser | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [ssoError, setSsoError] = useState<string | null>(null);
  const [gameData, setGameData] = useState<GameBootstrapData | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<GameTab>(parseInitialTab);
  const [soundMuted, setSoundMutedState] = useState<boolean>(() => isSoundMuted());
  const [themeMode, setThemeMode] = useState<"dark" | "light">(() => {
    const saved = window.localStorage.getItem("ccss_game_theme");
    return saved === "light" ? "light" : "dark";
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", themeMode);
    window.localStorage.setItem("ccss_game_theme", themeMode);
  }, [themeMode]);

  const handleToggleSound = () => {
    setSoundMutedState((prev) => {
      const next = !prev;
      setSoundMuted(next);
      return next;
    });
  };

  const loadGameData = useCallback(async (showSpinner = true) => {
    if (showSpinner) setRefreshing(true);
    setDataError(null);
    try {
      const payload = await apiRequest<GameBootstrapData>("/api/games");
      setGameData(payload);
    } catch (err: any) {
      setDataError(err?.message || "無法載入遊戲同步資料");
    } finally {
      if (showSpinner) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    resolveCcssMainUrl();
    const bootstrapAuth = async () => {
      const mainUrl = resolveCcssMainUrl();
      const params = new URLSearchParams(window.location.search);
      const ssoToken = params.get("sso");
      if (ssoToken) {
        try {
          const verified = await apiRequest<{ user: GameUser }>(
            "/api/auth/sso-verify",
            {
              method: "POST",
              body: JSON.stringify({ token: ssoToken, main_url: mainUrl }),
            }
          );
          setUser(verified.user);
        } catch (err: any) {
          setUser(null);
          setSsoError(
            err?.message || "CCSS SSO 一鍵登入憑證已失效，請從本站重新連動登入。"
          );
        } finally {
          params.delete("sso");
          const qs = params.toString();
          const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ""}`;
          window.history.replaceState({}, "", nextUrl);
        }
        setAuthLoading(false);
        return;
      }

      try {
        const me = await apiRequest<{ user: GameUser | null }>("/api/auth/me");
        if (me?.user) setUser(me.user);
      } catch {
        setUser(null);
      } finally {
        setAuthLoading(false);
      }
    };

    void bootstrapAuth();
  }, []);

  useEffect(() => {
    if (user) {
      void loadGameData(true);
    } else {
      setGameData(null);
    }
  }, [user, loadGameData]);

  const handleSelectTab = (tab: GameTab) => {
    setActiveTab(tab);
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    if (tab === "home" || tab === "mistakes") {
      void loadGameData(false);
    }
    const params = new URLSearchParams(window.location.search);
    if (tab === "city") {
      params.delete("tab");
      const search = params.toString();
      window.history.replaceState(
        {},
        "",
        `/word-city/${search ? `?${search}` : ""}`
      );
    } else {
      params.set("tab", tab);
      const nextPath = isStandaloneCityRoute ? "/" : window.location.pathname;
      window.history.replaceState({}, "", `${nextPath}?${params.toString()}`);
    }
  };

  const handleLogout = async () => {
    try {
      await apiRequest("/api/auth/logout", { method: "POST" });
    } catch {
      // Clear local session regardless.
    }
    setUser(null);
    setGameData(null);
  };

  if (authLoading) {
    return (
      <main className="app-loading-screen">
        <div className="glass-panel loading-card">
          <BouncingLogo size="lg" title="CCSS 英文學習競技場" />
          <Loader2 size={28} className="spin-fast" />
          <strong>正在連線 CCSS_Game 競技場與積分資料庫...</strong>
        </div>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="app-frame">
        <AuthPortal
          ssoError={ssoError}
          onLoggedIn={(loggedInUser) => {
            setSsoError(null);
            setUser(loggedInUser);
          }}
        />
      </main>
    );
  }

  return (
    <div className={`app-frame ${isStandaloneCityRoute ? "app-frame--standalone-city" : ""}`}>
      <div className="ambient-bg-layer" aria-hidden="true">
        <span className="ambient-orb orb-1" />
        <span className="ambient-orb orb-2" />
        <span className="ambient-orb orb-3" />
        <span className="ambient-spark s1">✦</span>
        <span className="ambient-spark s2">✧</span>
        <span className="ambient-spark s3">⚡</span>
        <span className="ambient-spark s4">✦</span>
      </div>
      {!isStandaloneCityRoute && (
        <NavbarHud
          user={user}
          data={gameData}
          activeTab={activeTab}
          onSelectTab={handleSelectTab}
          onRefresh={() => void loadGameData(true)}
          refreshing={refreshing}
          onLogout={() => void handleLogout()}
          themeMode={themeMode}
          onToggleTheme={() =>
            setThemeMode((prev) => (prev === "dark" ? "light" : "dark"))
          }
          soundMuted={soundMuted}
          onToggleSound={handleToggleSound}
        />
      )}

      <main className="app-main-content">
        {dataError && (
          <div className="alert-banner alert-error" role="alert">
            {dataError}
          </div>
        )}

        {!gameData && dataError ? (
          <div className="glass-panel loading-card inline-loader" style={{ flexDirection: "column", alignItems: "flex-start", gap: "12px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", fontWeight: 700 }}>
              <ShieldAlert size={20} />
              <span>目前身分（{user.display_name || user.username} · {user.role}）無法載入遊戲資料</span>
            </div>
            <p style={{ margin: 0, opacity: 0.85, fontSize: "0.92rem" }}>
              若你剛在 CCSS 主站切換帳號或首次連線時發生身分不同步，請點擊下方按鈕直接帶入目前主站登入中的學生帳號。
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
              <a
                href={buildMainSsoRelinkUrl(activeTab)}
                className="btn btn-primary btn-sm"
              >
                <RefreshCw size={15} />
                從 CCSS 主站重新連動帳號
              </a>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleLogout()}
              >
                <LogOut size={15} />
                登出並手動切換帳號
              </button>
            </div>
          </div>
        ) : !gameData ? (
          <div className="glass-panel loading-card inline-loader">
            <Loader2 size={26} className="spin-fast" />
            <span>正在載入對戰房間、25 宮格與 Word City 領地圖...</span>
          </div>
        ) : activeTab === "home" ? (
          <HomeArena
            user={user}
            data={gameData}
            onSelectTab={handleSelectTab}
            onSyncNeeded={() => loadGameData(false)}
          />
        ) : activeTab === "unlocks" ? (
          <Suspense
            fallback={
              <div className="glass-panel loading-card inline-loader">
                <Loader2 size={26} className="spin-fast" />
                <span>正在載入遊戲收藏圖鑑...</span>
              </div>
            }
          >
            <UnlocksArena data={gameData} />
          </Suspense>
        ) : (
          <Suspense
            fallback={
              <div className="glass-panel loading-card inline-loader">
                <Loader2 size={26} className="spin-fast" />
                <span>正在快速載入競技場...</span>
              </div>
            }
          >
            {activeTab === "battle" ? (
              <BattleArena user={user} data={gameData} onSyncNeeded={() => loadGameData(false)} />
            ) : activeTab === "grid" ? (
              <GridChallenge data={gameData} onSyncNeeded={() => loadGameData(false)} />
            ) : activeTab === "city" ? (
              <WordCityArena
                user={user}
                data={gameData}
                onSyncNeeded={() => loadGameData(false)}
                standalone={isStandaloneCityRoute}
                onExitStandalone={() => handleSelectTab("home")}
              />
            ) : activeTab === "reorder" ? (
              <SentenceReorderArena onSyncNeeded={() => loadGameData(false)} />
            ) : activeTab === "worldboss" ? (
              <WorldBossArena user={user} data={gameData} onSyncNeeded={() => loadGameData(false)} onSelectTab={handleSelectTab} />
            ) : activeTab === "shop" ? (
              <ShopArena data={gameData} onSyncNeeded={() => loadGameData(false)} onSelectTab={handleSelectTab} />
            ) : activeTab === "mistakes" ? (
              <MistakesArena onSyncNeeded={() => loadGameData(false)} />
            ) : activeTab === "ranking" ? (
              <RankingArena user={user} />
            ) : (
              <WheelArena data={gameData} onSyncNeeded={() => loadGameData(false)} />
            )}
          </Suspense>
        )}
      </main>
    </div>
  );
}

export default App;
