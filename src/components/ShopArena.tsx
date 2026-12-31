import React, { useEffect, useMemo, useState } from "react";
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
  Users,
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

type CategoryFilter = "all" | "world_boss" | "battle" | "grid" | "city" | "wheel" | "collection";

const CATEGORY_TABS: Array<{ id: CategoryFilter; label: string }> = [
  { id: "all", label: "全部遊戲商品" },
  { id: "world_boss", label: "👹 暗夜魔王專屬" },
  { id: "battle", label: "⚔️ 英語對戰" },
  { id: "grid", label: "🟦 25 宮格" },
  { id: "city", label: "🏙️ Word City" },
  { id: "wheel", label: "🎡 幸運轉盤" },
  { id: "collection", label: "🏅 收藏系列" },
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
  const [marketListings, setMarketListings] = useState<Array<{
    id: number;
    purchase_id: number;
    seller_id: number;
    product_key: string;
    ask_price: number;
    seller_name?: string;
  }>>([]);
  const [myListings, setMyListings] = useState<Array<{
    id: number;
    purchase_id: number;
    product_key: string;
    ask_price: number;
    status: string;
  }>>([]);
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketAskPrice, setMarketAskPrice] = useState<number>(100);

  const loadMarketplace = async () => {
    setMarketLoading(true);
    try {
      const res = await apiRequest<{ listings: typeof marketListings; mine: typeof myListings }>(
        "/api/shop/market"
      );
      setMarketListings(res.listings);
      setMyListings(res.mine);
    } catch (err: any) {
      setErrorMessage(err?.message || "無法載入玩家交易所");
    } finally {
      setMarketLoading(false);
    }
  };

  useEffect(() => {
    void loadMarketplace();
  }, []);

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

  const handleListItem = async (purchaseId: number) => {
    setBusyKey(`list:${purchaseId}`);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      await apiRequest("/api/shop/market/list", {
        method: "POST",
        body: JSON.stringify({ purchase_id: purchaseId, ask_price: marketAskPrice }),
      });
      playSfx("success");
      setStatusMessage(`道具已上架交易所，售價 ${marketAskPrice} 商店積分。`);
      await loadMarketplace();
      await onSyncNeeded();
    } catch (err: any) {
      setErrorMessage(err?.message || "上架失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleCancelListing = async (listingId: number) => {
    setBusyKey(`cancel:${listingId}`);
    try {
      await apiRequest("/api/shop/market/cancel", {
        method: "POST",
        body: JSON.stringify({ listing_id: listingId }),
      });
      setStatusMessage("已取消交易所上架，道具仍留在背包。");
      await loadMarketplace();
      await onSyncNeeded();
    } catch (err: any) {
      setErrorMessage(err?.message || "取消上架失敗");
    } finally {
      setBusyKey(null);
    }
  };

  const handleBuyListing = async (listingId: number) => {
    setBusyKey(`buy:${listingId}`);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      const res = await apiRequest<{ purchased_key: string; shop_balance: number }>(
        "/api/shop/market/buy",
        { method: "POST", body: JSON.stringify({ listing_id: listingId }) }
      );
      playSfx("success");
      setStatusMessage(`交易成功！道具已加入背包（剩餘商店積分 ${res.shop_balance.toLocaleString()}）。`);
      await loadMarketplace();
      await onSyncNeeded();
    } catch (err: any) {
      playSfx("mineAlarm");
      setErrorMessage(err?.message || "交易失敗");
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
  const dailyDealKeys = [
    "boss_combo_charge",
    "battle_focus_hour",
    "city_quick_expand",
    "wheel_double_luck",
  ];
  const todayIndex = new Date().getDay();
  const dailyDealKey = dailyDealKeys[todayIndex % dailyDealKeys.length];
  const dailyDeal = products.find((item) => item.product_key === dailyDealKey) ?? null;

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

      {dailyDeal && (
        <section className="glass-panel shop-daily-deal">
          <div className="shop-daily-deal-copy">
            <span className="pill-chip pill-chip--warn">今日限時推薦</span>
            <div className="shop-daily-deal-title">
              <span aria-hidden="true">{dailyDeal.icon}</span>
              <div>
                <h2>{dailyDeal.name}</h2>
                <p>{dailyDeal.duration_label}</p>
              </div>
            </div>
          </div>
          <div className="shop-daily-deal-action">
            <strong>{dailyDeal.price.toLocaleString()} 商店積分</strong>
            <button
              type="button"
              className="btn btn-primary"
              disabled={
                busyKey === dailyDeal.product_key ||
                data.shop_balance < dailyDeal.price ||
                (!dailyDeal.repeatable && inventoryMap.ownedSet.has(dailyDeal.product_key))
              }
              onClick={() => void handleBuy(dailyDeal)}
            >
              <Sparkles size={15} />
              {!dailyDeal.repeatable && inventoryMap.ownedSet.has(dailyDeal.product_key)
                ? "已收藏"
                : data.shop_balance < dailyDeal.price
                ? "積分不足"
                : "立即購買"}
            </button>
          </div>
        </section>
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

      <section className="glass-panel shop-marketplace">
        <div className="shop-marketplace-head">
          <div>
            <strong><Users size={16} /> 玩家交易所</strong>
            <small className="muted">上架背包道具、設定售價、與同學安全交易商店積分</small>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={marketLoading}
            onClick={() => void loadMarketplace()}
          >
            {marketLoading ? <Loader2 size={14} className="spin-fast" /> : "刷新"}
          </button>
        </div>

        <div className="shop-market-layout">
          <div className="shop-market-listings">
            <h3>正在販售</h3>
            {marketListings.length === 0 ? (
              <div className="shop-market-empty">目前沒有玩家商品上架。</div>
            ) : (
              marketListings.map((listing) => {
                const product = products.find((p) => p.product_key === listing.product_key);
                return (
                  <article key={listing.id} className="shop-market-row">
                    <span className="shop-market-icon">{product?.icon || "🎁"}</span>
                    <div className="shop-market-copy">
                      <strong>{product?.name || listing.product_key}</strong>
                      <small>{listing.seller_name || "玩家"} 上架中</small>
                    </div>
                    <strong className="shop-market-price">{listing.ask_price} 分</strong>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busyKey === `buy:${listing.id}`}
                      onClick={() => void handleBuyListing(listing.id)}
                    >
                      {busyKey === `buy:${listing.id}` ? "交易中..." : "購買"}
                    </button>
                  </article>
                );
              })
            )}
          </div>

          <aside className="shop-market-my-items">
            <h3>我的可上架背包</h3>
            <label className="shop-market-price-input">
              預設售價
              <input
                type="number"
                min={10}
                max={10000}
                value={marketAskPrice}
                onChange={(e) => setMarketAskPrice(Math.max(10, Math.min(10000, Number(e.target.value) || 10)))}
              />
            </label>
            {(data.purchases || [])
              .filter((p) => p.status === "inventory")
              .filter((p) => products.find((item) => item.product_key === p.product_key)?.repeatable)
              .slice(0, 8)
              .map((purchase) => {
                const product = products.find((item) => item.product_key === purchase.product_key);
                return (
                  <div key={purchase.id} className="shop-market-inventory-row">
                    <span>{product?.icon || "🎁"} {product?.name || purchase.product_key}</span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busyKey === `list:${purchase.id}`}
                      onClick={() => void handleListItem(purchase.id)}
                    >
                      上架
                    </button>
                  </div>
                );
              })}
            {myListings.filter((l) => l.status === "active").length > 0 && (
              <div className="shop-market-my-listings">
                <h4>我的上架中</h4>
                {myListings.filter((l) => l.status === "active").map((listing) => (
                  <div key={listing.id} className="shop-market-inventory-row">
                    <span>{listing.ask_price} 分</span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busyKey === `cancel:${listing.id}`}
                      onClick={() => void handleCancelListing(listing.id)}
                    >
                      下架
                    </button>
                  </div>
                ))}
              </div>
            )}
          </aside>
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
