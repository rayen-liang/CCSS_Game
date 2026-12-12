import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { apiRequest, resolveCcssMainUrl } from "./api";
import { AuthPortal } from "./components/AuthPortal";
import { BattleArena } from "./components/BattleArena";
import { GridChallenge } from "./components/GridChallenge";
import { NavbarHud } from "./components/NavbarHud";
import { WheelArena } from "./components/WheelArena";
import { WordCityArena } from "./components/WordCityArena";
import type { GameBootstrapData, GameTab, GameUser } from "./types";
import { isSoundMuted, setSoundMuted } from "./utils/arcadeFx";

function parseInitialTab(): GameTab {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get("tab");
  if (tab === "battle" || tab === "grid" || tab === "city" || tab === "wheel") return tab;
  return "battle";
}

export function App() {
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
      const params = new URLSearchParams(window.location.search);
      const ssoToken = params.get("sso");
      if (ssoToken) {
        try {
          const verified = await apiRequest<{ user: GameUser }>(
            "/api/auth/sso-verify",
            {
              method: "POST",
              body: JSON.stringify({ token: ssoToken }),
            }
          );
          setUser(verified.user);
        } catch (err: any) {
          setSsoError(
            err?.message || "CCSS SSO 一鍵登入憑證已失效，請從本站重新進入或手動登入。"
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
    const params = new URLSearchParams(window.location.search);
    params.set("tab", tab);
    window.history.replaceState({}, "", `${window.location.pathname}?${params.toString()}`);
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
          <Loader2 size={32} className="spin-fast" />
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
    <div className="app-frame">
      <div className="ambient-bg-layer" aria-hidden="true">
        <span className="ambient-orb orb-1" />
        <span className="ambient-orb orb-2" />
        <span className="ambient-orb orb-3" />
        <span className="ambient-spark s1">✦</span>
        <span className="ambient-spark s2">✧</span>
        <span className="ambient-spark s3">⚡</span>
        <span className="ambient-spark s4">✦</span>
      </div>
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

      <main className="app-main-content">
        {dataError && (
          <div className="alert-banner alert-error" role="alert">
            {dataError}
          </div>
        )}

        {!gameData ? (
          <div className="glass-panel loading-card inline-loader">
            <Loader2 size={26} className="spin-fast" />
            <span>正在載入對戰房間、25 宮格與 Word City 領地圖...</span>
          </div>
        ) : activeTab === "battle" ? (
          <BattleArena
            user={user}
            data={gameData}
            onSyncNeeded={() => loadGameData(false)}
          />
        ) : activeTab === "grid" ? (
          <GridChallenge
            data={gameData}
            onSyncNeeded={() => loadGameData(false)}
          />
        ) : activeTab === "city" ? (
          <WordCityArena
            user={user}
            data={gameData}
            onSyncNeeded={() => loadGameData(false)}
          />
        ) : (
          <WheelArena
            data={gameData}
            onSyncNeeded={() => loadGameData(false)}
          />
        )}
      </main>
    </div>
  );
}

export default App;
