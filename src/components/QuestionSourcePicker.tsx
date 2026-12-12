import React, { useEffect, useState } from "react";
import { BookMarked, Check, Loader2 } from "lucide-react";
import { apiRequest } from "../api";
import type { QuestionBankOption, QuestionSourcePref } from "../types";
import { playSfx } from "../utils/arcadeFx";

interface QuestionSourcePickerProps {
  target: "mine" | "raid";
  title: string;
  description?: string;
  banks: QuestionBankOption[];
  pref?: QuestionSourcePref;
  onSaved: () => Promise<void> | void;
  compact?: boolean;
}

export const QuestionSourcePicker: React.FC<QuestionSourcePickerProps> = ({
  target,
  title,
  description,
  banks,
  pref,
  onSaved,
  compact = false,
}) => {
  const [bankId, setBankId] = useState<string>(
    pref?.bank_id != null ? String(pref.bank_id) : ""
  );
  const [scope, setScope] = useState<string>(pref?.scope || "");
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ text: string; tone: "success" | "error" } | null>(null);

  useEffect(() => {
    setBankId(pref?.bank_id != null ? String(pref.bank_id) : "");
    setScope(pref?.scope || "");
  }, [pref?.bank_id, pref?.scope]);

  const selectedBank = banks.find((b) => String(b.id) === bankId) || null;
  const scopes = selectedBank?.scopes || [];

  const handleBankChange = (nextBankId: string) => {
    setBankId(nextBankId);
    setScope("");
    setStatusMsg(null);
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    playSfx("select");
    try {
      await apiRequest("/api/game-prefs/question-source", {
        method: "POST",
        body: JSON.stringify({
          target,
          bank_id: bankId ? Number(bankId) : null,
          scope: bankId ? scope : "",
        }),
      });
      await onSaved();
      setStatusMsg({
        text: selectedBank
          ? `已套用：${selectedBank.name}${scope ? ` ／ ${scope}` : "（全部單元）"}`
          : "已切換為「全部已發布題庫」隨機出題",
        tone: "success",
      });
    } catch (err: any) {
      setStatusMsg({
        text: err?.message || "儲存題庫範圍設定失敗",
        tone: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  const currentSummary = selectedBank
    ? `${selectedBank.name}${scope ? ` ・ ${scope}` : " ・ 全部範圍"}`
    : "全部已發布題庫";

  return (
    <form
      className={`qsource-picker ${compact ? "is-compact" : ""}`}
      onSubmit={handleSave}
    >
      <div className="qsource-head">
        <div className="qsource-title-wrap">
          <BookMarked size={17} />
          <div>
            <strong>{title}</strong>
            {description && <p>{description}</p>}
          </div>
        </div>
        <span className="qsource-active-pill" title="目前出題來源">
          目前：{currentSummary}
        </span>
      </div>

      <div className="qsource-controls">
        <label className="qsource-field">
          <span>題庫名稱</span>
          <select
            className="text-input"
            value={bankId}
            onChange={(e) => handleBankChange(e.target.value)}
            disabled={saving}
          >
            <option value="">全部已發布題庫（隨機抽取）</option>
            {banks.map((b) => (
              <option key={b.id} value={String(b.id)}>
                {b.name} ({b.question_count} 題)
              </option>
            ))}
          </select>
        </label>

        <label className="qsource-field">
          <span>範圍／單元</span>
          <select
            className="text-input"
            value={scope}
            onChange={(e) => {
              setScope(e.target.value);
              setStatusMsg(null);
            }}
            disabled={saving || !bankId || scopes.length === 0}
          >
            <option value="">
              {!bankId
                ? "（請先選擇特定題庫）"
                : scopes.length === 0
                ? "全部單元"
                : `全部單元（共 ${selectedBank?.question_count ?? 0} 題）`}
            </option>
            {scopes.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name} ({s.question_count} 題)
              </option>
            ))}
          </select>
        </label>

        <button
          type="submit"
          className="btn btn-primary btn-sm qsource-save-btn"
          disabled={saving}
        >
          {saving ? <Loader2 size={15} className="spin-fast" /> : <Check size={15} />}
          {saving ? "儲存中..." : "套用範圍"}
        </button>
      </div>

      {statusMsg && (
        <div
          className={`qsource-feedback ${statusMsg.tone === "error" ? "is-error" : "is-success"}`}
          role="status"
        >
          {statusMsg.text}
        </div>
      )}
    </form>
  );
};
