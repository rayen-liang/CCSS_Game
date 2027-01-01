import React, { useState } from "react";
import { ArrowUpRight, Gamepad2, Lock, Sparkles, UserCheck } from "lucide-react";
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

  const initialTab =
    window.location.pathname.replace(/\/+$/, "") === "/word-city"
      ? "city"
      : new URLSearchParams(window.location.search).get("tab") || "battle";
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
            CCSS_Game
          </span>
        </div>

        <h1 className="auth-title">
          英語競技場
        </h1>

        <div className="auth-game-preview-grid">
          <div className="preview-mini-card tone-battle">
            <span className="preview-emoji">⚔️</span>
            <div>
              <strong>英語極速對戰</strong>
            </div>
          </div>
          <div className="preview-mini-card tone-grid">
            <span className="preview-emoji">🟦</span>
            <div>
              <strong>雙板 25 宮格</strong>
            </div>
          </div>
          <div className="preview-mini-card tone-city">
            <span className="preview-emoji">🏙️</span>
            <div>
              <strong>Word City 領土戰</strong>
            </div>
          </div>
          <div className="preview-mini-card tone-reorder">
            <span className="preview-emoji">🧩</span>
            <div>
              <strong>句子重組挑戰館</strong>
            </div>
          </div>
          <div className="preview-mini-card tone-worldboss">
            <span className="preview-emoji">👹</span>
            <div>
              <strong>19:00 暗夜魔王討伐戰</strong>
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

      </form>
    </div>
  );
};
