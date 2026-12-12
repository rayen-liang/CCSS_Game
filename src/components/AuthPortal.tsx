import React, { useState } from "react";
import { ArrowUpRight, Gamepad2, Lock, ShieldCheck, Sparkles, UserCheck } from "lucide-react";
import { apiRequest, buildMainSsoRelinkUrl } from "../api";
import type { GameUser } from "../types";
import { BouncingLogo } from "./BouncingLogo";

interface AuthPortalProps {
  onLoggedIn: (user: GameUser) => void;
  ssoError?: string | null;
}

export const AuthPortal: React.FC<AuthPortalProps> = ({ onLoggedIn, ssoError }) => {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(ssoError || null);

  const initialTab = new URLSearchParams(window.location.search).get("tab") || "battle";
  const relinkUrl = buildMainSsoRelinkUrl(initialTab);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError("請輸入 CCSS 本站帳號與密碼");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const data = await apiRequest<{ user: GameUser }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: username.trim(), password }),
      });
      onLoggedIn(data.user);
    } catch (err: any) {
      setError(err?.message || "登入失敗，請確認帳號與密碼");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-shell">
      <div className="auth-hero-card glass-panel">
        <div className="auth-badge-row">
          <BouncingLogo size="md" title="CCSS 英文學習競技場" />
          <span className="arcade-pill">
            <Gamepad2 size={15} />
            CCSS_Game 獨立競技場
          </span>
          <span className="sync-pill">
            <ShieldCheck size={15} />
            即時同步本站 Supabase 積分
          </span>
        </div>

        <h1 className="auth-title">
          英語對戰・25 宮格・Word City・句子重組・暗夜魔王
        </h1>
        <p className="auth-subtitle">
          CCSS 競技場集結五大遊戲模式！你在這裡賺取的{" "}
          <strong>系統積分</strong>、<strong>商店積分</strong> 與{" "}
          <strong>免費轉盤次數</strong>，都會即時寫回 CCSS 本站資料庫，主站「🎡 積分轉盤」立即同步生效。
        </p>

        <div className="auth-game-preview-grid">
          <div className="preview-mini-card tone-battle">
            <span className="preview-emoji">⚔️</span>
            <div>
              <strong>英語極速對戰</strong>
              <p>60 秒即時 PK，贏得對戰積分＋免費轉盤</p>
            </div>
          </div>
          <div className="preview-mini-card tone-grid">
            <span className="preview-emoji">🟦</span>
            <div>
              <strong>雙板 25 宮格</strong>
              <p>自由挑題解鎖連線，換取商店幣與轉盤機會</p>
            </div>
          </div>
          <div className="preview-mini-card tone-city">
            <span className="preview-emoji">🏙️</span>
            <div>
              <strong>Word City 領土戰</strong>
              <p>六角領地擴張、炸彈地雷與 3 題拆彈反擊</p>
            </div>
          </div>
          <div className="preview-mini-card tone-reorder">
            <span className="preview-emoji">🧩</span>
            <div>
              <strong>句子重組挑戰館</strong>
              <p>點擊字詞重組英文佳句，連對再賺免費轉盤</p>
            </div>
          </div>
          <div className="preview-mini-card tone-worldboss">
            <span className="preview-emoji">👹</span>
            <div>
              <strong>19:00 暗夜魔王討伐戰</strong>
              <p>每晚限時 60 分團體共戰 30,000 HP，贏 +1000 積分！</p>
            </div>
          </div>
        </div>

        <div className="auth-return-row">
          <a
            href={relinkUrl}
            className="btn btn-secondary"
          >
            從 CCSS 主站一鍵連動並進入遊戲
            <ArrowUpRight size={16} />
          </a>
        </div>
      </div>

      <form className="auth-form-card glass-panel" onSubmit={handleSubmit}>
        <div className="form-header">
          <div className="form-icon">
            <UserCheck size={22} />
          </div>
          <div>
            <h2>直接使用 CCSS 帳號登入</h2>
            <p>支援與 CCSS 本站完全相同的帳號密碼或從本站一鍵 SSO 進入</p>
          </div>
        </div>

        {error && (
          <div className="alert-banner alert-error" role="alert">
            {error}
          </div>
        )}

        <label className="field-label">
          <span>使用者帳號（Username）</span>
          <input
            type="text"
            className="text-input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="請輸入 CCSS 帳號"
            autoComplete="username"
            disabled={submitting}
          />
        </label>

        <label className="field-label">
          <span>登入密碼（Password）</span>
          <div className="input-with-icon">
            <Lock size={16} className="input-leading-icon" />
            <input
              type="password"
              className="text-input has-leading"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="請輸入密碼"
              autoComplete="current-password"
              disabled={submitting}
            />
          </div>
        </label>

        <button
          type="submit"
          className="btn btn-primary btn-full"
          disabled={submitting}
        >
          <Sparkles size={17} />
          {submitting ? "驗證同步中..." : "進入 CCSS_Game 競技場"}
        </button>

        <p className="auth-hint">
          提示：如果你已在 CCSS 本站登入，也可以直接點選本站左側或「遊戲」頁籤中的「前往 CCSS_Game 競技場」，系統將自動帶入一次性 SSO 憑證免輸密碼登入。
        </p>
      </form>
    </div>
  );
};
