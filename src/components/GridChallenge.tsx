import React, { useMemo, useState } from "react";
import confetti from "canvas-confetti";
import { Check, Grid2x2, Palette, Sparkles, Ticket, X } from "lucide-react";
import { apiRequest, uid } from "../api";
import type { GameBootstrapData, GridCellData } from "../types";
import { playSfx } from "../utils/arcadeFx";

interface GridChallengeProps {
  data: GameBootstrapData;
  onSyncNeeded: () => Promise<void> | void;
}

export const GridChallenge: React.FC<GridChallengeProps> = ({
  data,
  onSyncNeeded,
}) => {
  const [selectedThemeId, setSelectedThemeId] = useState<string>("");
  const [pendingCell, setPendingCell] = useState<{
    boardId: number;
    cellIndex: number;
    useFreeTicket: boolean;
  } | null>(null);
  const [hoverIndex, setHoverIndex] = useState<{
    boardId: number;
    cellIndex: number;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    tone: "success" | "error";
  } | null>(null);

  const ownedThemes = useMemo(() => {
    const ownedKeys = new Set(
      (data.purchases || [])
        .filter((p) => p.status === "owned")
        .map((p) => p.product_key)
    );
    return (data.themes || []).filter((theme) =>
      ownedKeys.has(`grid_theme_${theme.id}`)
    );
  }, [data.purchases, data.themes]);

  const freeTickets = useMemo(
    () =>
      (data.purchases || []).filter(
        (p) => p.product_key === "grid_free_fill" && p.status === "inventory"
      ),
    [data.purchases]
  );

  const activeFreeTicket = freeTickets[0] || null;
  const remainingDailyPaid = Math.max(0, 3 - (data.grid_used_today || 0));

  const executeClaim = async (
    boardId: number,
    cellIndex: number,
    useFreeTicket: boolean
  ) => {
    setSubmitting(true);
    setFeedback(null);
    try {
      const result = await apiRequest<{
        free_fill?: boolean;
        balance?: number;
        completed_lines?: number;
        reward_spins?: number;
        shop_points?: number;
      }>("/api/grid/claim", {
        method: "POST",
        body: JSON.stringify({
          board_id: boardId,
          cell_index: cellIndex,
          theme_id: selectedThemeId ? Number(selectedThemeId) : null,
          purchase_id:
            useFreeTicket && activeFreeTicket ? activeFreeTicket.id : null,
          request_id: uid("grid"),
        }),
      });

      const lineBonus = result.completed_lines
        ? ` 🎉 完成 ${result.completed_lines} 條連線，獲得 ${result.reward_spins || 0} 次轉盤（同步至 CCSS 本站）與 ${result.shop_points || 0} 商店積分！`
        : "";
      setFeedback({
        text: `${
          result.free_fill
            ? "免積分填格成功！"
            : `填格成功，剩餘遊戲積分 ${result.balance ?? 0}。`
        }${lineBonus}`,
        tone: "success",
      });
      playSfx(result.completed_lines ? "success" : "select");
      if (result.completed_lines) {
        confetti({ particleCount: 100, spread: 80, origin: { y: 0.6 } });
      }
      setPendingCell(null);
      await onSyncNeeded();
    } catch (err: any) {
      setFeedback({
        text: err?.message || "填格失敗，請稍後再試",
        tone: "error",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="game-section page-enter">
      <div className="section-hero hero-grid glass-panel">
        <div className="hero-copy">
          <span className="eyebrow">COMMUNITY BOARD · DOUBLE 5×5 LINE RUSH</span>
          <h1>🟦 25 宮格挑戰</h1>
          <p>
            與全班同學共享兩個 5×5 宮格棋盤！支付 5 點遊戲積分填入格子，達成{" "}
            <strong>直線 / 橫線 / 對角線</strong> 即可賺取{" "}
            <strong>商店積分</strong> 與 <strong>免費轉盤次數</strong>（即時同步回本站）。
          </p>
        </div>

        <div className="hero-metrics-grid">
          <div className="metric-box">
            <span>共用遊戲積分</span>
            <strong>{data.wallet_balance}</strong>
          </div>
          <div className="metric-box">
            <span>今日剩餘付費格數</span>
            <strong>{remainingDailyPaid} / 3</strong>
          </div>
          <div className="metric-box">
            <span>免積分填格券</span>
            <strong>{freeTickets.length} 張</strong>
          </div>
          <div className="metric-box">
            <span>單格填格費用</span>
            <strong>5 點</strong>
          </div>
        </div>
      </div>

      {feedback && (
        <div className={`alert-banner alert-${feedback.tone}`} role="status">
          {feedback.text}
        </div>
      )}

      <div className="glass-panel grid-toolbar">
        <div className="grid-theme-picker">
          <label htmlFor="grid-theme-select">
            <Palette size={16} />
            <span>我的填格樣式主題</span>
          </label>
          <select
            id="grid-theme-select"
            className="select-input"
            value={selectedThemeId}
            onChange={(e) => setSelectedThemeId(e.target.value)}
          >
            <option value="">白底黑字（經典預設）</option>
            {ownedThemes.map((theme) => (
              <option key={theme.id} value={String(theme.id)}>
                {theme.name}
              </option>
            ))}
          </select>
        </div>
        <p className="toolbar-note">
          游標停在空格時會標亮所屬直／橫／斜線，方便快速規劃連線策略！
        </p>
      </div>

      <div className="grid-boards-container">
        {(data.boards || []).map((board) => {
          const cellMap = new Map<number, GridCellData>(
            (board.cells || []).map((c) => [c.cell_index, c])
          );
          const refCell =
            pendingCell?.boardId === board.id
              ? pendingCell.cellIndex
              : hoverIndex?.boardId === board.id
              ? hoverIndex.cellIndex
              : null;
          const refRow = refCell !== null ? Math.floor(refCell / 5) : -1;
          const refCol = refCell !== null ? refCell % 5 : -1;
          const onDiag1 = refCell !== null && refRow === refCol;
          const onDiag2 = refCell !== null && refRow + refCol === 4;

          return (
            <article key={board.id} className="glass-panel grid-board-card">
              <div className="board-header">
                <div className="board-title">
                  <Grid2x2 size={18} />
                  <h2>
                    格盤 {board.id} · 第 {board.round_number} 輪
                  </h2>
                </div>
                <span className="line-badge">
                  已完成 {board.completed_lines} 條連線
                </span>
              </div>

              <div className="five-by-five-grid">
                {Array.from({ length: 25 }, (_, index) => {
                  const row = Math.floor(index / 5);
                  const col = index % 5;
                  const isGuideLine =
                    refCell !== null &&
                    index !== refCell &&
                    (row === refRow ||
                      col === refCol ||
                      (onDiag1 && row === col) ||
                      (onDiag2 && row + col === 4));

                  const cell = cellMap.get(index);
                  if (cell) {
                    const customStyle =
                      cell.background_color && !cell.filled_by_rainbow
                        ? ({
                            background: cell.background_color,
                            color: cell.text_color || "#0f172a",
                            "--cell-i": index,
                          } as React.CSSProperties)
                        : ({ "--cell-i": index } as React.CSSProperties);
                    return (
                      <div
                        key={index}
                        className={`grid-cell is-filled ${
                          cell.filled_by_rainbow ? "is-rainbow" : ""
                        } ${isGuideLine ? "is-guide-line" : ""}`}
                        style={customStyle}
                        title={`#${index + 1} · ${cell.display_name}`}
                      >
                        <small>#{index + 1}</small>
                        <strong>{cell.display_name}</strong>
                      </div>
                    );
                  }

                  const isPending =
                    pendingCell?.boardId === board.id &&
                    pendingCell?.cellIndex === index;

                  return (
                    <div
                      key={index}
                      className={`grid-cell-slot ${isPending ? "is-pending" : ""}`}
                      style={{ "--cell-i": index } as React.CSSProperties}
                      onMouseEnter={() =>
                        setHoverIndex({ boardId: board.id, cellIndex: index })
                      }
                      onMouseLeave={() => setHoverIndex(null)}
                    >
                      <button
                        type="button"
                        className={`grid-cell is-empty ${
                          isGuideLine ? "is-guide-line" : ""
                        }`}
                        disabled={submitting}
                        onClick={() => {
                          playSfx("select");
                          setPendingCell({
                            boardId: board.id,
                            cellIndex: index,
                            useFreeTicket: false,
                          });
                        }}
                        aria-label={`格盤 ${board.id} 第 ${index + 1} 格（支付 5 點填入）`}
                      >
                        <span className="plus-mark">＋</span>
                        <small>{index + 1}</small>
                      </button>

                      {activeFreeTicket && (
                        <button
                          type="button"
                          className="free-ticket-chip"
                          disabled={submitting}
                          title="使用免積分填格券"
                          onClick={() => {
                            playSfx("select");
                            setPendingCell({
                              boardId: board.id,
                              cellIndex: index,
                              useFreeTicket: true,
                            });
                          }}
                        >
                          <Ticket size={11} />
                          券
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </article>
          );
        })}
      </div>

      {pendingCell && (
        <div
          className="glass-panel confirm-drawer confirm-dock-floating"
          role="region"
          aria-label="確認填格"
        >
          <div className="confirm-copy">
            <Sparkles size={18} />
            <span>
              確認使用{" "}
              <strong>
                {pendingCell.useFreeTicket ? "免積分填格券 (0 點)" : "5 點遊戲積分"}
              </strong>{" "}
              填入「格盤 {pendingCell.boardId}」第{" "}
              <strong>{pendingCell.cellIndex + 1}</strong> 格？
            </span>
          </div>
          <div className="confirm-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setPendingCell(null)}
              disabled={submitting}
            >
              <X size={15} />
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={submitting}
              onClick={() =>
                void executeClaim(
                  pendingCell.boardId,
                  pendingCell.cellIndex,
                  pendingCell.useFreeTicket
                )
              }
            >
              <Check size={15} />
              {submitting ? "處理中..." : "確認填入"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
