import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  Coins,
  Disc3,
  Flame,
  Loader2,
  Package,
  Shield,
  ShoppingBag,
  Skull,
  Sparkles,
  Zap,
} from "lucide-react";
import { apiRequest } from "../api";
import type { GameBootstrapData, GameTab, ShopProductItem, ShopPurchaseItem } from "../types";
import { playSfx } from "../utils/arcadeFx";

interface ShopArenaProps {
  data: GameBootstrapData;
  onSyncNeeded: () => Promise<void> | void;
  onSelectTab: (tab: GameTab) => void;
}

type CategoryFilter = "all" | "world_boss" | "battle" | "grid" | "city" | "wheel";

const CATEGORY_TABS: Array<{ id: CategoryFilter; label: string }> = [
  { id: "all", label: "全部遊戲商品" },
  { id: "world_boss", label: "👹 暗夜魔王專屬" },
  { id: "battle", label: "⚔️ 英語對戰" },
  { id: "grid", label: "🟦 25 宮格" },
  { id: "city", label: "🏙️ Word City" },
  { id: "wheel", label: "🎡 幸運轉盤" },
];

export const ShopArena: React.FC<ShopArenaProps> = ({
  data,
  onSyncNeeded,
  onSelectTab,
}) => {
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const products: ShopProductItem[] = useMemo(
    () => data.shop_products ?? [],
    [data.shop_products]
  );

  const filteredProducts = useMemo(() => {
    if (categoryFilter === "all") return products;
    return products.filter((p) => p.category === categoryFilter);
  }, [products, categoryFilter]);

  const inventoryMap = useMemo(() => {
    const counts = new Map<string, number>();
    const ownedSet = new Set<string>();
    const wheelTicketRows: ShopPurchaseItem[] = [];
    for (const row of data.purchases || []) {
      if (row.status === "inventory") {
        counts.set(row.product_key, (counts.get(row.product_key) ?? 0) + 1);
        if (row.product_key === "wheel_spin") {
          wheelTicketRows.push(row);
        }
      }
      if (row.status === "owned" || row.status === "active" || row.status === "inventory") {
        ownedSet.add(row.product_key);
      }
    }
    return { counts, ownedSet, wheelTicketRows };
  }, [data.purchases]);

  const handleBuy = async (item: ShopProductItem) => {
    setBusyKey(item.product_key);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      const res = await apiRequest<{
        shop_balance: number;
      }>("/api/shop/purchases", {
        method: "POST",
        body: JSON.stringify({ product_key: item.product_key }),
      });
      playSfx("success");
      setStatusMessage(
        `購買成功！「${item.name}」已放入你的遊戲背包（剩餘商店積分 ${res.shop_balance.toLocaleString()}）。`
      );
      await onSyncNeeded();
    } catch (err: any) {
      playSfx("mineAlarm");
      setErrorMessage(err?.message || "購買商品失敗，請稍後再試。");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSpinTicket = async (purchaseId: number) => {
    setBusyKey(`spin:${purchaseId}`);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      const res = await apiRequest<{ points_awarded: number; shop_balance: number }>(
        `/api/shop/purchases/${purchaseId}/spin`,
        { method: "POST" }
      );
      playSfx("success");
      setStatusMessage(
        `🎡 商店轉盤券抽中 +${res.points_awarded} 商店積分！（最新商店積分 ${res.shop_balance.toLocaleString()}）`
      );
      await onSyncNeeded();
    } catch (err: any) {
      playSfx("mineAlarm");
      setErrorMessage(err?.message || "使用商店轉盤券失敗。");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSummonDirect = async () => {
    setBusyKey("world_boss_summon_now");
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      await apiRequest("/api/world-boss/summon", { method: "POST" });
      playSfx("success");
      await onSyncNeeded();
      onSelectTab("worldboss");
    } catch (err: any) {
      playSfx("mineAlarm");
      setErrorMessage(err?.message || "召喚暗夜魔王失敗。");
    } finally {
      setBusyKey(null);
    }
  };

  const summonCount = inventoryMap.counts.get("world_boss_summon") ?? 0;

  return (
    <div className="arena-section shop-arena">
      <section className="glass-panel shop-hero-card">
        <div className="shop-hero-copy">
          <div className="home-hero-badges">
            <span className="pill-chip pill-chip--primary">CCSS 遊戲專用道具商店</span>
            <span className="pill-chip">僅顯示遊戲可用道具 · 購買即時同步主站背包</span>
          </div>
          <h2>🛍️ 遊戲專用道具商店</h2>
          <p className="muted">
            這裡精選所有能帶入競技場的實戰道具，特別加入「暗夜魔王」三大專屬道具：免死金牌、最大傷害強化與無限時召喚魔王卷。一般商店裝飾與學習加倍卡仍保留於 CCSS 主站。
          </p>
        </div>

        <div className="shop-wallet-card">
          <small><Coins size={14} /> 目前可用商店積分</small>
          <strong>{data.shop_balance.toLocaleString()}</strong>
          <span>系統積分 {data.system_score.toLocaleString()}</span>
        </div>
      </section>

      {statusMessage && (
        <div className="alert-banner alert-success" role="status">
          <CheckCircle2 size={18} />
          <span>{statusMessage}</span>
        </div>
      )}
      {errorMessage && (
        <div className="alert-banner alert-error" role="alert">
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Boss Items Quick Action Banner */}
      <section className="glass-panel shop-boss-callout">
        <div className="shop-boss-callout-copy">
          <strong>👹 暗夜魔王（Krampus）三大專屬新商品</strong>
          <div className="shop-boss-callout-chips">
            <span><Shield size={14} /> 免死金牌：免疫 1 次扣命或 0 命復活 5 條命</span>
            <span><Zap size={14} /> 最大傷害：下一題命中必打出 50 HP</span>
            <span><Flame size={14} /> 無限時召喚卷：1 分鐘倒數開戰＋全體 1 小時共戰（不影響今晚 19:00 原場）</span>
          </div>
        </div>
        <div className="shop-boss-callout-actions">
          {summonCount > 0 && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busyKey === "world_boss_summon_now"}
              onClick={() => void handleSummonDirect()}
            >
              {busyKey === "world_boss_summon_now" ? <Loader2 size={14} className="spin-fast" /> : "🕯️"}
              立即召喚魔王（持有 {summonCount} 張）
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => onSelectTab("worldboss")}
          >
            <Skull size={14} />
            前往暗夜魔王戰場
          </button>
        </div>
      </section>

      {/* Wheel Tickets in Inventory */}
      {inventoryMap.wheelTicketRows.length > 0 && (
        <section className="glass-panel shop-tickets-panel">
          <div>
            <strong><Disc3 size={16} /> 待使用的商店轉盤次數券（{inventoryMap.wheelTicketRows.length} 張）</strong>
            <small className="muted">每張可抽 +10～+50 商店積分</small>
          </div>
          <div className="shop-ticket-buttons">
            {inventoryMap.wheelTicketRows.slice(0, 5).map((ticket) => (
              <button
                key={ticket.id}
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busyKey === `spin:${ticket.id}`}
                onClick={() => void handleSpinTicket(ticket.id)}
              >
                {busyKey === `spin:${ticket.id}` ? <Loader2 size={14} className="spin-fast" /> : "🎡"}
                使用轉盤券 #{ticket.id}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Category Filter Pills */}
      <div className="shop-filter-row" role="tablist" aria-label="遊戲商店分類篩選">
        {CATEGORY_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={categoryFilter === tab.id}
            className={`shop-filter-pill ${categoryFilter === tab.id ? "active" : ""}`}
            onClick={() => setCategoryFilter(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Product Grid */}
      <div className="shop-products-grid">
        {filteredProducts.map((item) => {
          const invCount = inventoryMap.counts.get(item.product_key) ?? 0;
          const isPermanentOwned = !item.repeatable && inventoryMap.ownedSet.has(item.product_key);
          const cantAfford = data.shop_balance < item.price;
          const isBusy = busyKey === item.product_key;

          return (
            <article
              key={item.product_key}
              className={`glass-panel shop-product-card ${item.category === "world_boss" ? "is-boss-item" : ""} ${isPermanentOwned ? "is-owned" : ""}`}
            >
              <div className="shop-product-head">
                <span className="shop-product-icon" aria-hidden="true">{item.icon}</span>
                <div className="shop-product-meta">
                  {item.category === "world_boss" && (
                    <span className="pill-chip pill-chip--warn">暗夜魔王專屬 NEW</span>
                  )}
                  {item.repeatable ? (
                    invCount > 0 ? (
                      <span className="pill-chip pill-chip--primary">
                        <Package size={12} /> 持有 {invCount}
                      </span>
                    ) : null
                  ) : isPermanentOwned ? (
                    <span className="pill-chip pill-chip--success">✓ 已永久解鎖</span>
                  ) : null}
                </div>
              </div>

              <h3>{item.name}</h3>
              <p className="muted">{item.duration_label}</p>

              {item.background_color && item.text_color && (
                <div
                  className="shop-theme-preview"
                  style={{
                    background: item.background_color,
                    color: item.text_color,
                  }}
                >
                  25 宮格主題預覽字樣
                </div>
              )}

              <div className="shop-product-foot">
                <div className="shop-price-tag">
                  <Sparkles size={14} />
                  <strong>{item.price.toLocaleString()}</strong>
                  <small>商店積分</small>
                </div>

                <button
                  type="button"
                  className={`btn btn-sm ${isPermanentOwned ? "btn-secondary" : "btn-primary"}`}
                  disabled={isPermanentOwned || cantAfford || isBusy}
                  onClick={() => void handleBuy(item)}
                >
                  {isBusy ? (
                    <>
                      <Loader2 size={14} className="spin-fast" />
                      購買中...
                    </>
                  ) : isPermanentOwned ? (
                    "已擁有"
                  ) : cantAfford ? (
                    `還差 ${(item.price - data.shop_balance).toLocaleString()} 分`
                  ) : (
                    <>
                      <ShoppingBag size={14} />
                      購買道具
                    </>
                  )}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
};
