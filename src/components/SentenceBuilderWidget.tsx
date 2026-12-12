import React, { useEffect, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { playSfx } from "../utils/arcadeFx";

interface SentenceBuilderWidgetProps {
  tokens: string[];
  value: string;
  onChange: (nextSentence: string) => void;
  disabled?: boolean;
  variant?: "default" | "mine" | "battle";
  placeholder?: string;
}

function reconstructSelectedIndices(tokens: string[], sentence: string): number[] {
  const clean = String(sentence || "").replace(/\s+/g, " ").trim();
  if (!clean || tokens.length === 0) return [];
  const used: number[] = [];
  let cursor = 0;
  while (cursor < clean.length) {
    let matchedIdx = -1;
    let matchedLen = 0;
    for (let i = 0; i < tokens.length; i += 1) {
      if (used.includes(i)) continue;
      const tok = String(tokens[i] || "").trim();
      if (!tok) continue;
      const slice = clean.slice(cursor);
      if (slice === tok || slice.startsWith(`${tok} `)) {
        if (tok.length > matchedLen) {
          matchedIdx = i;
          matchedLen = tok.length;
        }
      }
    }
    if (matchedIdx < 0) return [];
    used.push(matchedIdx);
    cursor += matchedLen;
    while (clean[cursor] === " ") cursor += 1;
  }
  return used;
}

export const SentenceBuilderWidget: React.FC<SentenceBuilderWidgetProps> = ({
  tokens,
  value,
  onChange,
  disabled = false,
  variant = "default",
  placeholder = "請依序點擊下方字詞片語，組出完整正確的英文句子…",
}) => {
  const tokenSignature = tokens.join("\u0001");
  const [selectedIndices, setSelectedIndices] = useState<number[]>(() =>
    reconstructSelectedIndices(tokens, value)
  );

  useEffect(() => {
    setSelectedIndices(reconstructSelectedIndices(tokens, value));
    // Re-sync when switching question (tokenSignature) or parent clears value externally.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokenSignature]);

  useEffect(() => {
    if (!value) {
      setSelectedIndices((prev) => (prev.length > 0 ? [] : prev));
    }
  }, [value]);

  const commitIndices = (next: number[]) => {
    setSelectedIndices(next);
    const nextSentence = next.map((idx) => tokens[idx]).join(" ");
    onChange(nextSentence);
  };

  const handlePickToken = (idx: number) => {
    if (disabled || selectedIndices.includes(idx)) return;
    playSfx("select");
    commitIndices([...selectedIndices, idx]);
  };

  const handleRemovePosition = (pos: number) => {
    if (disabled) return;
    playSfx("select");
    commitIndices(selectedIndices.filter((_, index) => index !== pos));
  };

  const handleUndo = () => {
    if (disabled || selectedIndices.length === 0) return;
    playSfx("select");
    commitIndices(selectedIndices.slice(0, -1));
  };

  const handleClear = () => {
    if (disabled || selectedIndices.length === 0) return;
    playSfx("select");
    commitIndices([]);
  };

  const usedSet = new Set(selectedIndices);

  return (
    <div className={`sentence-builder variant-${variant}`}>
      <div className="sb-tray" aria-live="polite">
        {selectedIndices.length > 0 ? (
          selectedIndices.map((tokenIdx, pos) => (
            <button
              key={`tray-${pos}-${tokenIdx}`}
              type="button"
              className="sb-chip is-selected"
              onClick={() => handleRemovePosition(pos)}
              disabled={disabled}
              title="點擊移除此字詞"
            >
              <span>{tokens[tokenIdx]}</span>
              <span className="sb-chip-x" aria-hidden="true">
                ×
              </span>
            </button>
          ))
        ) : (
          <span className="sb-placeholder">{placeholder}</span>
        )}
      </div>

      <div className="sb-bank">
        {tokens.map((token, idx) => {
          const isUsed = usedSet.has(idx);
          return (
            <button
              key={`bank-${idx}-${token}`}
              type="button"
              className={`sb-chip ${isUsed ? "is-used" : ""}`}
              onClick={() => handlePickToken(idx)}
              disabled={disabled || isUsed}
            >
              {token}
            </button>
          );
        })}
      </div>

      <div className="sb-toolbar">
        <span className="sb-progress-hint">
          已擺放 {selectedIndices.length} / {tokens.length} 個字詞
        </span>
        <div className="sb-toolbar-btns">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleUndo}
            disabled={disabled || selectedIndices.length === 0}
          >
            <RotateCcw size={14} />
            復原
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleClear}
            disabled={disabled || selectedIndices.length === 0}
          >
            <Trash2 size={14} />
            清空
          </button>
        </div>
      </div>
    </div>
  );
};
