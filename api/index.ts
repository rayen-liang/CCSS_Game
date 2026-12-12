import crypto from "node:crypto";
import zlib from "node:zlib";
import postgres from "postgres";

const GAME_COOKIE_NAME = "ccss_game_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

export interface GameUser {
  id: number;
  username: string;
  display_name: string;
  role: string;
  email?: string;
  rainbow_name?: boolean;
  is_anonymous?: boolean;
  auth_source?: string;
}

interface SessionEnvelope {
  user: GameUser;
}

class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let sqlClient: ReturnType<typeof postgres> | null = null;

function getCcssOrigin(): string {
  return (process.env.CCSS_ORIGIN || "https://ccss-learning.vercel.app").replace(/\/+$/, "");
}

function normalizeAllowedMainOrigin(raw: unknown): string | null {
  const cleaned = String(raw ?? "").trim().replace(/\/+$/, "");
  if (!cleaned || cleaned.length > 256) return null;
  try {
    const parsed = new URL(cleaned);
    const host = (parsed.hostname || "").toLowerCase();
    const isLocal = parsed.protocol === "http:" && (host === "localhost" || host === "127.0.0.1");
    const isVercel = parsed.protocol === "https:" && host.endsWith(".vercel.app") && host.length > ".vercel.app".length;
    const isConfigured = `${parsed.protocol}//${parsed.host}`.toLowerCase() === getCcssOrigin().toLowerCase();
    if (isLocal || isVercel || isConfigured) {
      return `${parsed.protocol}//${parsed.host}`;
    }
  } catch {
    // Ignore malformed origin
  }
  return null;
}

function verifyItsDangerousSsoToken(
  token: string,
  maxAgeSeconds = 600
): { user_id: number; username?: string; display_name?: string; role?: string } | null {
  const secret = process.env.CCSS_SESSION_SECRET?.trim();
  if (!secret || secret.length < 32) return null;
  const lastDot = token.lastIndexOf(".");
  if (lastDot <= 0) return null;
  const msg = token.slice(0, lastDot);
  const sig = token.slice(lastDot + 1);
  const derivedKey = crypto.createHash("sha1").update(`ccss-sso-handoff-v1signer${secret}`).digest();
  const expectedSig = base64UrlEncode(crypto.createHmac("sha1", derivedKey).update(msg).digest());
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  const secondDot = msg.lastIndexOf(".");
  if (secondDot <= 0) return null;
  const rawPayload = msg.slice(0, secondDot);
  const tsPart = msg.slice(secondDot + 1);
  try {
    const tsBuf = base64UrlDecode(tsPart);
    if (tsBuf.length === 0 || tsBuf.length > 8) return null;
    let issuedAt = 0;
    for (const byte of tsBuf) issuedAt = issuedAt * 256 + byte;
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec - issuedAt > maxAgeSeconds) return null;

    let payloadBuf: Buffer;
    if (rawPayload.startsWith(".")) {
      payloadBuf = zlib.inflateSync(base64UrlDecode(rawPayload.slice(1)));
    } else {
      payloadBuf = base64UrlDecode(rawPayload);
    }
    const parsed = JSON.parse(payloadBuf.toString("utf8")) as Record<string, unknown>;
    const uid = Number(parsed?.user_id);
    if (!Number.isInteger(uid) || uid <= 0) return null;
    return {
      user_id: uid,
      username: typeof parsed.username === "string" ? parsed.username : undefined,
      display_name: typeof parsed.display_name === "string" ? parsed.display_name : undefined,
      role: typeof parsed.role === "string" ? parsed.role : undefined,
    };
  } catch {
    return null;
  }
}

function getSessionSecret(): string {
  return (
    process.env.CCSS_GAME_SESSION_SECRET ||
    process.env.CCSS_SESSION_SECRET ||
    "ccss-game-dev-fallback-secret-change-in-vercel-env"
  );
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
  return Buffer.from(padded, "base64");
}

function signSession(user: GameUser): string {
  const payload = {
    user,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  };
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = crypto
    .createHmac("sha256", getSessionSecret())
    .update(`ccss-game-session-v1:${encoded}`)
    .digest();
  return `${encoded}.${base64UrlEncode(sig)}`;
}

function verifySessionEnvelope(token: string | undefined): SessionEnvelope | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expected = base64UrlEncode(
    crypto
      .createHmac("sha256", getSessionSecret())
      .update(`ccss-game-session-v1:${encoded}`)
      .digest()
  );
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(base64UrlDecode(encoded).toString("utf8")) as {
      user?: GameUser;
      exp?: number;
    };
    if (!parsed.user || !parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return { user: parsed.user };
  } catch {
    return null;
  }
}

function verifyCcssPassword(password: string, encoded: string): boolean {
  try {
    const [algorithm, iterationsRaw, saltHex, digestHex] = encoded.split("$");
    if (algorithm !== "pbkdf2_sha256") return false;
    const iterations = Number(iterationsRaw);
    if (!Number.isFinite(iterations) || iterations < 1000) return false;
    const derived = crypto.pbkdf2Sync(
      password,
      Buffer.from(saltHex, "hex"),
      iterations,
      32,
      "sha256"
    );
    const target = Buffer.from(digestHex, "hex");
    return derived.length === target.length && crypto.timingSafeEqual(derived, target);
  } catch {
    return false;
  }
}

function parseCookies(request: Request): Record<string, string> {
  const header = request.headers.get("cookie") || "";
  const out: Record<string, string> = {};
  for (const chunk of header.split(";")) {
    const idx = chunk.indexOf("=");
    if (idx <= 0) continue;
    const key = chunk.slice(0, idx).trim();
    const val = chunk.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function getSessionUser(request: Request): GameUser | null {
  const cookies = parseCookies(request);
  const parsed = verifySessionEnvelope(cookies[GAME_COOKIE_NAME])?.user;
  if (!parsed) return null;
  return {
    ...parsed,
    id: Number(parsed.id),
  };
}

function makeSessionCookieHeader(token: string, request: Request): string {
  const isHttps =
    request.url.startsWith("https://") ||
    request.headers.get("x-forwarded-proto") === "https";
  const secureFlag =
    process.env.CCSS_COOKIE_SECURE === "false" ? false : isHttps || process.env.VERCEL === "1";
  return [
    `${GAME_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_TTL_SECONDS}`,
    secureFlag ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function clearSessionCookieHeader(request: Request): string {
  const isHttps =
    request.url.startsWith("https://") ||
    request.headers.get("x-forwarded-proto") === "https";
  const secureFlag =
    process.env.CCSS_COOKIE_SECURE === "false" ? false : isHttps || process.env.VERCEL === "1";
  return [
    `${GAME_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    secureFlag ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function getDb(): ReturnType<typeof postgres> | null {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) return null;
  if (!sqlClient) {
    sqlClient = postgres(url, {
      ssl: url.includes("localhost") || url.includes("127.0.0.1") ? false : "require",
      max: 2,
      idle_timeout: 20,
      connect_timeout: 5,
      prepare: false,
    });
  }
  return sqlClient;
}

function requireDb(): ReturnType<typeof postgres> {
  const db = getDb();
  if (!db) {
    throw new ApiError(503, "尚未設定共用 Supabase DATABASE_URL，請在 Vercel 環境變數中設定後再試。");
  }
  return db;
}

function requireStudent(request: Request): GameUser {
  const user = getSessionUser(request);
  if (!user) throw new ApiError(401, "請先登入 CCSS 學生帳號。");
  if (user.role !== "student") throw new ApiError(403, "此遊戲競技場僅開放學生帳號遊玩。");
  return user;
}

async function readJsonBody<T = Record<string, unknown>>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new ApiError(400, "無效的 JSON 請求格式。");
  }
}

type TxSql = postgres.TransactionSql<{}>;

async function studentScore(tx: TxSql, studentId: number, includeAdjustments = true): Promise<number> {
  const [row] = await tx<Array<{ score: string | number }>>`
    WITH best_answers AS (
      SELECT question_id, MAX(COALESCE(earned_points, 0)) AS points
      FROM attempts WHERE student_id = ${studentId} GROUP BY question_id
    )
    SELECT
      COALESCE((SELECT SUM(points) FROM best_answers), 0)
      + COALESCE((SELECT SUM(points_awarded) FROM daily_login_rewards WHERE student_id = ${studentId}), 0)
      + COALESCE((SELECT SUM(points) FROM activity_rewards WHERE student_id = ${studentId}), 0)
      + COALESCE((SELECT SUM(points) FROM system_point_rewards WHERE student_id = ${studentId}), 0)
      + COALESCE((SELECT SUM(points_awarded - points_spent) FROM wheel_spins WHERE student_id = ${studentId}), 0)
      + COALESCE((SELECT SUM(system_points) FROM battle_rewards WHERE student_id = ${studentId}), 0)
      + COALESCE((SELECT SUM(points) FROM shop_question_rewards WHERE student_id = ${studentId}), 0)
      AS score
  `;
  let total = Number(row?.score ?? 0);
  if (includeAdjustments) {
    const [adj] = await tx<Array<{ points: string | number }>>`
      SELECT COALESCE(SUM(points), 0) AS points
      FROM student_score_adjustments
      WHERE student_id = ${studentId} AND score_type = 'system'
    `;
    total += Number(adj?.points ?? 0);
  }
  return total;
}

async function shopBalance(tx: TxSql, studentId: number, knownScore?: number): Promise<number> {
  const score = knownScore ?? (await studentScore(tx, studentId));
  await tx`
    INSERT INTO shop_wallet_adjustments(student_id, opening_adjustment)
    SELECT ${studentId}, -COALESCE(SUM(points_spent), 0) FROM wheel_spins
    WHERE student_id = ${studentId} ON CONFLICT (student_id) DO NOTHING
  `;
  const [opening] = await tx<Array<{ opening_adjustment: string | number }>>`
    SELECT opening_adjustment FROM shop_wallet_adjustments WHERE student_id = ${studentId}
  `;
  const [ledger] = await tx<Array<{ adjustment: string | number }>>`
    SELECT
      COALESCE((SELECT SUM(points_spent) FROM wheel_spins WHERE student_id = ${studentId}), 0)
      + COALESCE((SELECT SUM(points) FROM shop_wallet_rewards WHERE student_id = ${studentId}), 0)
      - COALESCE((SELECT SUM(price_paid) FROM shop_purchases WHERE student_id = ${studentId}), 0)
      - COALESCE((SELECT SUM(shop_points_spent) FROM wheel_spins WHERE student_id = ${studentId}), 0)
      AS adjustment
  `;
  return Math.max(0, score + Number(ledger?.adjustment ?? 0) + Number(opening?.opening_adjustment ?? 0));
}

async function gameWalletBalance(tx: TxSql, studentId: number): Promise<number> {
  const [row] = await tx<Array<{ balance: string | number }>>`
    SELECT
      COALESCE((SELECT amount FROM game_wallet_opening_balances WHERE student_id = ${studentId}), 0)
      + COALESCE((SELECT SUM(amount) FROM game_wallet_transactions WHERE student_id = ${studentId}), 0)
      + COALESCE((SELECT SUM(points) FROM student_score_adjustments WHERE student_id = ${studentId} AND score_type = 'game'), 0)
      AS balance
  `;
  return Number(row?.balance ?? 0);
}

async function initializeGameWallet(tx: TxSql, studentId: number): Promise<void> {
  const existing = await tx`
    SELECT 1 FROM game_wallet_opening_balances WHERE student_id = ${studentId}
  `;
  if (existing.length > 0) return;
  const baseScore = Math.max(0, await studentScore(tx, studentId, false));
  await tx`
    INSERT INTO game_wallet_opening_balances(student_id, amount)
    VALUES (${studentId}, ${baseScore})
    ON CONFLICT (student_id) DO NOTHING
  `;
}

async function changeGameWallet(
  tx: TxSql,
  studentId: number,
  amount: number,
  sourceKey: string,
  description: string
): Promise<number> {
  const prev = await tx<Array<{ amount: number }>>`
    SELECT amount FROM game_wallet_transactions
    WHERE student_id = ${studentId} AND source_key = ${sourceKey}
  `;
  if (prev.length > 0) {
    if (Number(prev[0].amount) !== amount) {
      throw new ApiError(409, "遊戲積分交易識別碼重複。");
    }
    return gameWalletBalance(tx, studentId);
  }
  const balance = await gameWalletBalance(tx, studentId);
  if (balance + amount < 0) {
    throw new ApiError(400, "遊戲積分不足。");
  }
  await tx`
    INSERT INTO game_wallet_transactions(student_id, amount, source_key, description)
    VALUES (${studentId}, ${amount}, ${sourceKey}, ${description})
  `;
  return balance + amount;
}

async function freeWheelBreakdown(
  tx: TxSql,
  studentId: number
): Promise<{ battle: number; grid_and_boss: number; streak: number; total: number }> {
  const [counts] = await tx<
    Array<{
      battle_cnt: string | number;
      streak_cnt: string | number;
      grid_cnt: string | number;
    }>
  >`
    SELECT
      (SELECT COUNT(*) FROM battle_rewards br
       WHERE br.student_id = ${studentId} AND br.free_wheel_awarded = TRUE
         AND NOT EXISTS (
           SELECT 1 FROM wheel_spins ws
           WHERE ws.student_id = br.student_id AND ws.wheel_type = 'battle' AND ws.battle_id = br.room_id
         )) AS battle_cnt,
      (SELECT COUNT(*) FROM daily_login_rewards r
       WHERE r.student_id = ${studentId} AND r.free_wheel_awarded = TRUE
         AND NOT EXISTS (
           SELECT 1 FROM wheel_spins w
           WHERE w.student_id = r.student_id AND w.wheel_type = 'streak' AND w.streak_day = r.streak_day
         )) AS streak_cnt,
      COALESCE((SELECT available_spins FROM grid_reward_spin_credits WHERE student_id = ${studentId}), 0) AS grid_cnt
  `;
  const battle = Number(counts?.battle_cnt ?? 0);
  const streak = Number(counts?.streak_cnt ?? 0);
  const grid_and_boss = Number(counts?.grid_cnt ?? 0);
  return { battle, grid_and_boss, streak, total: battle + grid_and_boss + streak };
}

async function freeWheelCount(tx: TxSql, studentId: number): Promise<number> {
  const bd = await freeWheelBreakdown(tx, studentId);
  return bd.total;
}

const ANIMAL_BADGES = [
  { badge_key: "animal-taiwan-macaque", badge_value: 1, title: "台灣獼猴", caption: "台灣森林中的靈巧訪客。", icon: "🐒" },
  { badge_key: "animal-taiwan-serow", badge_value: 2, title: "台灣長鬃山羊", caption: "在陡峭山壁間自在行走。", icon: "🐐" },
  { badge_key: "animal-taiwan-blue-magpie", badge_value: 3, title: "台灣藍鵲", caption: "亮麗長尾穿梭於低海拔森林。", icon: "🐦" },
  { badge_key: "animal-mikado-pheasant", badge_value: 4, title: "帝雉", caption: "高山森林裡的珍貴身影。", icon: "🦚" },
  { badge_key: "animal-swinhoes-pheasant", badge_value: 5, title: "藍腹鷴", caption: "藍羽與紅腳是醒目特徵。", icon: "🐓" },
  { badge_key: "animal-taiwan-partridge", badge_value: 6, title: "台灣山鷓鴣", caption: "在中高海拔森林地面活動。", icon: "🐤" },
  { badge_key: "animal-taiwan-bamboo-partridge", badge_value: 7, title: "台灣竹雞", caption: "常在竹林與草叢間覓食。", icon: "🐥" },
  { badge_key: "animal-taiwan-barbet", badge_value: 8, title: "台灣擬啄木", caption: "森林裡響亮的綠色居民。", icon: "🦜" },
  { badge_key: "animal-taiwan-yuhina", badge_value: 9, title: "冠羽畫眉", caption: "頭頂冠羽是牠的特色。", icon: "🐦" },
  { badge_key: "animal-taiwan-hwamei", badge_value: 10, title: "台灣噪眉", caption: "以清亮鳴唱聞名的森林鳥類。", icon: "🎶" },
  { badge_key: "animal-taiwan-whistling-thrush", badge_value: 11, title: "台灣紫嘯鶇", caption: "常出現在溪流與潮濕山林。", icon: "🪶" },
  { badge_key: "animal-taiwan-liocichla", badge_value: 12, title: "台灣藪鳥", caption: "橙色斑紋點亮山區林下。", icon: "🧡" },
  { badge_key: "animal-taiwan-rosefinch", badge_value: 13, title: "台灣朱雀", caption: "棲息於高山灌叢與林緣。", icon: "🐦" },
  { badge_key: "animal-alishan-bush-warbler", badge_value: 14, title: "台灣叢樹鶯", caption: "在高山草叢與灌木間活動。", icon: "🌿" },
  { badge_key: "animal-taiwan-salamander", badge_value: 15, title: "台灣山椒魚", caption: "冰河孑遺，生活於高山溪谷。", icon: "🦎" },
  { badge_key: "animal-alishan-salamander", badge_value: 16, title: "阿里山山椒魚", caption: "阿里山區高山森林的珍稀兩棲類。", icon: "🌲" },
  { badge_key: "animal-nanhut-salamander", badge_value: 17, title: "南湖山椒魚", caption: "南湖大山高海拔環境的特有居民。", icon: "🏔️" },
  { badge_key: "animal-sonanis-salamander", badge_value: 18, title: "楚南氏山椒魚", caption: "棲息於台灣中高海拔山區。", icon: "💧" },
  { badge_key: "animal-guanwu-salamander", badge_value: 19, title: "觀霧山椒魚", caption: "觀霧山區雲霧森林中的小型兩棲類。", icon: "🌫️" },
  { badge_key: "animal-broad-tailed-swallowtail", badge_value: 20, title: "寬尾鳳蝶", caption: "台灣特有的珍稀大型鳳蝶。", icon: "🦋" },
] as const;

function pickRandomChoice<T>(items: readonly T[]): T {
  return items[crypto.randomInt(0, items.length)];
}

/* =====================================================================
   Battle Helpers
   ===================================================================== */
function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const BATTLE_ROUND_TIMEOUT_MS = 20000;
const BATTLE_REVEAL_MS = 2400;
const BATTLE_ASYNC_MATCH_MAX_MS = 120000;
const FAIR_TIMING_COMPENSATION_MS = 3500;

interface BossProfileSpec {
  id: string;
  level: number;
  name: string;
  title: string;
  emoji: string;
  description: string;
  accuracy: number;
  min_ms: number;
  max_ms: number;
  win_game_points: number;
  win_shop_points: number;
  lose_game_points: number;
  free_wheel_daily: boolean;
  accent: string;
}

const BOSS_PROFILES: BossProfileSpec[] = [
  {
    id: "rookie_beeps",
    level: 1,
    name: "Beeps",
    title: "LV.1 機械練習員",
    emoji: "🤖",
    description: "剛啟動的新手陪練機，正確率 65%，出招溫和適合熱身練習。",
    accuracy: 0.65,
    min_ms: 4800,
    max_ms: 8500,
    win_game_points: 40,
    win_shop_points: 10,
    lose_game_points: 15,
    free_wheel_daily: false,
    accent: "#10b981",
  },
  {
    id: "knight_vex",
    level: 2,
    name: "Vex",
    title: "LV.2 銀翼文法騎士",
    emoji: "🛡️",
    description: "中階守護騎士，正確率 78%，穩健作答考驗你的基礎實力。",
    accuracy: 0.78,
    min_ms: 3000,
    max_ms: 6200,
    win_game_points: 70,
    win_shop_points: 20,
    lose_game_points: 20,
    free_wheel_daily: false,
    accent: "#0ea5e9",
  },
  {
    id: "lord_pyro",
    level: 3,
    name: "Pyro",
    title: "LV.3 烈焰詞彙領主",
    emoji: "🔥",
    description: "高階菁英領主，正確率 88%、2～4 秒閃電反應，考驗詞彙直覺！",
    accuracy: 0.88,
    min_ms: 1900,
    max_ms: 4300,
    win_game_points: 110,
    win_shop_points: 35,
    lose_game_points: 25,
    free_wheel_daily: false,
    accent: "#f59e0b",
  },
  {
    id: "emperor_omega",
    level: 4,
    name: "Omega",
    title: "LV.4 虛空幻影大帝",
    emoji: "👑",
    description: "傳說級終極大魔王！95% 極高命中率 + 1～2.8 秒極速神反應；每日首勝額外賞賜 1 次免費轉盤！",
    accuracy: 0.95,
    min_ms: 1100,
    max_ms: 2800,
    win_game_points: 160,
    win_shop_points: 60,
    lose_game_points: 35,
    free_wheel_daily: true,
    accent: "#a855f7",
  },
];

function findBossProfile(bossId: string): BossProfileSpec | null {
  return BOSS_PROFILES.find((b) => b.id === bossId) ?? null;
}

function computeFairElapsedMs(roundStartedAt: unknown, clientElapsedRaw: unknown): number {
  const startMs = roundStartedAt ? new Date(String(roundStartedAt)).getTime() : Date.now();
  const serverElapsed = Math.max(0, Date.now() - startMs);
  const clampedServer = Math.min(BATTLE_ROUND_TIMEOUT_MS, serverElapsed);
  const parsedClient = Number(clientElapsedRaw);
  if (Number.isFinite(parsedClient) && parsedClient >= 0) {
    const fairFloor = Math.max(120, clampedServer - FAIR_TIMING_COMPENSATION_MS);
    const fairCeil = Math.min(BATTLE_ROUND_TIMEOUT_MS, Math.max(fairFloor, clampedServer + 50));
    return Math.round(Math.min(fairCeil, Math.max(fairFloor, parsedClient)));
  }
  return Math.round(clampedServer);
}

interface BossPlanEntry {
  response: string;
  is_correct: boolean;
  elapsed_ms: number;
}

interface BossStudentAnswerEntry {
  question_index: number;
  response: string;
  is_correct: boolean;
  elapsed_ms: number;
  pass_card_used: boolean;
}

let bossTableEnsured = false;

async function ensureBossBattleTable(tx: TxSql): Promise<void> {
  if (bossTableEnsured) return;
  await tx`
    CREATE TABLE IF NOT EXISTS battle_boss_rooms (
      id SERIAL PRIMARY KEY,
      student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      boss_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      questions JSONB NOT NULL,
      boss_plan JSONB NOT NULL,
      student_answers JSONB NOT NULL DEFAULT '[]'::jsonb,
      current_question INTEGER NOT NULL DEFAULT 0,
      round_started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      winner TEXT,
      reward_summary JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      finished_at TIMESTAMPTZ
    )
  `;
  bossTableEnsured = true;
}

function buildBossPlan(questions: BattleQuestion[], boss: BossProfileSpec): BossPlanEntry[] {
  return questions.map((q) => {
    const roll = crypto.randomInt(0, 1000) / 1000;
    const isCorrect = roll < boss.accuracy;
    const wrongs = q.options.filter((opt) => opt.toLowerCase() !== q.answer.toLowerCase());
    const response = isCorrect
      ? q.answer
      : wrongs.length > 0
      ? wrongs[crypto.randomInt(0, wrongs.length)]
      : q.options[0];
    const elapsedMs = crypto.randomInt(boss.min_ms, boss.max_ms + 1);
    return { response, is_correct: isCorrect, elapsed_ms: elapsedMs };
  });
}

function scoreBossPair(
  player: BossStudentAnswerEntry,
  bot: BossPlanEntry
): "me" | "opponent" | "tie" {
  if (player.is_correct && !bot.is_correct) return "me";
  if (bot.is_correct && !player.is_correct) return "opponent";
  if (player.is_correct && bot.is_correct) {
    if (player.elapsed_ms < bot.elapsed_ms) return "me";
    if (bot.elapsed_ms < player.elapsed_ms) return "opponent";
  }
  return "tie";
}

function formatBossBattleState(
  room: Record<string, unknown>,
  studentDisplayName: string,
  lastReveal: Record<string, unknown> | null = null
) {
  const boss = findBossProfile(String(room.boss_id)) ?? BOSS_PROFILES[0];
  const questions = (room.questions as BattleQuestion[]) || [];
  const bossPlan = (room.boss_plan as BossPlanEntry[]) || [];
  const answers = (room.student_answers as BossStudentAnswerEntry[]) || [];
  let myWins = 0;
  let oppWins = 0;
  for (let i = 0; i < answers.length; i += 1) {
    const a = answers[i];
    const b = bossPlan[a.question_index];
    if (!b) continue;
    const outcome = scoreBossPair(a, b);
    if (outcome === "me") myWins += 1;
    else if (outcome === "opponent") oppWins += 1;
  }
  const currQ = Number(room.current_question || 0);
  const activeQ = room.status === "active" && questions[currQ] ? questions[currQ] : null;
  const studentId = Number(room.student_id);
  const winnerVal = room.winner ? String(room.winner) : null;
  const reward = (room.reward_summary as Record<string, unknown> | null) ?? null;

  return {
    id: Number(room.id),
    mode: String(room.mode),
    status: String(room.status),
    current_question: currQ,
    question: activeQ
      ? {
          prompt: activeQ.prompt,
          options: activeQ.options,
          category: activeQ.category,
          difficulty: activeQ.difficulty,
        }
      : null,
    own_answer: null,
    opponent_answer: null,
    remaining_ms: BATTLE_ROUND_TIMEOUT_MS,
    round_timeout_ms: BATTLE_ROUND_TIMEOUT_MS,
    reveal_remaining_ms: 0,
    phase: "question",
    correct_answer: null,
    reveal_until: null,
    host_id: studentId,
    guest_id: -boss.level,
    winner_id: winnerVal === "me" ? studentId : winnerVal === "boss" ? -boss.level : null,
    host_name: studentDisplayName || "你",
    guest_name: `${boss.emoji} ${boss.title}·${boss.name}`,
    my_reward: reward
      ? {
          game_points: Number(reward.game_points ?? 0),
          system_points: Number(reward.system_points ?? 0),
          shop_points: Number(reward.shop_points ?? 0),
          free_wheel_awarded: Boolean(reward.free_wheel_awarded),
        }
      : null,
    my_round_wins: myWins,
    opponent_round_wins: oppWins,
    is_boss: true,
    boss_id: boss.id,
    boss_profile: boss,
    last_round_reveal: lastReveal,
  };
}

async function expireBattleRooms(
  tx: TxSql,
  opts: { roomId?: number; studentId?: number } = {}
): Promise<void> {
  if (opts.roomId !== undefined) {
    await tx`
      UPDATE battle_rooms SET status = 'cancelled'
      WHERE id = ${opts.roomId} AND status IN ('waiting', 'active')
        AND created_at < CURRENT_TIMESTAMP - INTERVAL '1 hour'
    `;
  } else if (opts.studentId !== undefined) {
    await tx`
      UPDATE battle_rooms SET status = 'cancelled'
      WHERE status IN ('waiting', 'active')
        AND created_at < CURRENT_TIMESTAMP - INTERVAL '1 hour'
        AND (host_id = ${opts.studentId} OR guest_id = ${opts.studentId})
    `;
  }
}

interface BattleQuestion {
  prompt: string;
  options: string[];
  answer: string;
  category?: string;
  difficulty?: string;
}

async function buildBattleQuestions(tx: TxSql, mode: string): Promise<BattleQuestion[]> {
  if (mode === "en_to_zh" || mode === "zh_to_en") {
    const rows = await tx<Array<{ word: string; meaning: string }>>`
      SELECT DISTINCT ON (LOWER(word)) word, meaning
      FROM vocabulary_entries ORDER BY LOWER(word), id
    `;
    if (rows.length < 5) {
      throw new ApiError(400, "單字對戰至少需要 5 筆單字。");
    }
    const field = mode === "en_to_zh" ? "meaning" : "word";
    const lookup = new Map<string, string>();
    for (const row of rows) {
      const k = mode === "en_to_zh" ? row[field] : row[field].toLowerCase();
      if (!lookup.has(k)) lookup.set(k, row[field]);
    }
    if (lookup.size < 4) {
      throw new ApiError(400, "單字題庫需有至少 4 個不同選項。");
    }
    const selected = shuffleArray(rows).slice(0, 5);
    return selected.map((row) => {
      const answer = row[field];
      const answerKey = mode === "en_to_zh" ? answer : answer.toLowerCase();
      const distractorPool = Array.from(lookup.entries())
        .filter(([k]) => k !== answerKey)
        .map(([, val]) => val);
      const options = shuffleArray([answer, ...shuffleArray(distractorPool).slice(0, 3)]);
      return {
        prompt: mode === "en_to_zh" ? row.word : row.meaning,
        options,
        answer,
        category: "Vocabulary",
      };
    });
  }
  if (mode !== "question_bank") {
    throw new ApiError(400, "對戰模式無效。");
  }
  const rows = await tx<
    Array<{
      category: string;
      difficulty: string;
      prompt: string;
      options: string[];
      answer: string;
    }>
  >`
    SELECT q.category, q.difficulty, q.prompt, q.options, q.answer
    FROM questions q
    LEFT JOIN question_banks b ON b.id = q.bank_id
    LEFT JOIN question_bank_scopes scope ON scope.bank_id = q.bank_id
         AND scope.name = BTRIM(q.scope)
    WHERE q.is_published = TRUE AND q.question_type = 'choice'
      AND q.created_for_assignment_id IS NULL
      AND (q.bank_id IS NULL OR (b.is_active = TRUE AND b.deleted_at IS NULL))
      AND (scope.id IS NULL OR (scope.is_active = TRUE AND scope.deleted_at IS NULL))
    ORDER BY RANDOM() LIMIT 30
  `;
  const questions: BattleQuestion[] = [];
  for (const row of rows) {
    if (Array.isArray(row.options) && row.options.length >= 2 && row.options.includes(row.answer)) {
      questions.push({
        prompt: row.prompt,
        options: row.options,
        answer: row.answer,
        category: row.category,
        difficulty: row.difficulty,
      });
    }
    if (questions.length === 5) break;
  }
  if (questions.length < 5) {
    throw new ApiError(400, "題庫對戰至少需要 5 題有效的已發布選擇題。");
  }
  return questions;
}

function computeRoundScores(
  playerIds: [number, number],
  answers: Array<{ question_index: number; student_id: number; is_correct: boolean; elapsed_ms: number }>,
  requireComplete = false
): Record<number, number> {
  const wins: Record<number, number> = { [playerIds[0]]: 0, [playerIds[1]]: 0 };
  for (let qIdx = 0; qIdx < 5; qIdx++) {
    const pair = new Map<number, (typeof answers)[number]>();
    for (const a of answers) {
      if (a.question_index === qIdx) pair.set(Number(a.student_id), a);
    }
    if (pair.size !== 2) {
      if (requireComplete) throw new ApiError(409, "對戰作答資料不完整，無法結算。");
      continue;
    }
    const first = pair.get(playerIds[0])!;
    const second = pair.get(playerIds[1])!;
    if (first.is_correct && !second.is_correct) {
      wins[playerIds[0]] += 1;
    } else if (second.is_correct && !first.is_correct) {
      wins[playerIds[1]] += 1;
    } else if (first.is_correct && second.is_correct) {
      if (first.elapsed_ms < second.elapsed_ms) wins[playerIds[0]] += 1;
      else if (second.elapsed_ms < first.elapsed_ms) wins[playerIds[1]] += 1;
    }
  }
  return wins;
}

function computePlayerBattleStats(
  answers: Array<{ is_correct: boolean; elapsed_ms: number }>,
  roundWins: number
) {
  const count = answers.length;
  const correctCount = answers.filter((a) => a.is_correct).length;
  const totalMs = answers.reduce((sum, a) => sum + Number(a.elapsed_ms || 0), 0);
  return {
    correct_count: correctCount,
    total_questions: count || 5,
    accuracy_pct: count > 0 ? Math.round((correctCount / 5) * 100) : 0,
    total_ms: totalMs,
    avg_ms: count > 0 ? Math.round(totalMs / count) : 0,
    round_wins: roundWins,
  };
}

async function settleBattle(tx: TxSql, room: Record<string, unknown>): Promise<void> {
  const hostId = Number(room.host_id);
  const guestId = Number(room.guest_id);
  const roomId = Number(room.id);
  const answers = await tx<
    Array<{ question_index: number; student_id: number; is_correct: boolean; elapsed_ms: number }>
  >`
    SELECT question_index, student_id, is_correct, elapsed_ms
    FROM battle_answers WHERE room_id = ${roomId}
  `;
  const wins = computeRoundScores([hostId, guestId], answers, true);
  let winner: number | null =
    wins[hostId] > wins[guestId] ? hostId : wins[guestId] > wins[hostId] ? guestId : null;
  if (winner === null) {
    const hostAns = answers.filter((a) => Number(a.student_id) === hostId);
    const guestAns = answers.filter((a) => Number(a.student_id) === guestId);
    const hostCorrect = hostAns.filter((a) => a.is_correct).length;
    const guestCorrect = guestAns.filter((a) => a.is_correct).length;
    if (hostCorrect !== guestCorrect) {
      winner = hostCorrect > guestCorrect ? hostId : guestId;
    } else {
      const hostMs = hostAns.reduce((s, a) => s + Number(a.elapsed_ms || 0), 0);
      const guestMs = guestAns.reduce((s, a) => s + Number(a.elapsed_ms || 0), 0);
      if (hostMs !== guestMs) {
        winner = hostMs < guestMs ? hostId : guestId;
      }
    }
  }
  const [act] = await tx<Array<{ multiplier: string | number }>>`
    SELECT COALESCE(EXP(SUM(LN(battle_multiplier))), 1) AS multiplier
    FROM activities WHERE status = 'published'
      AND starts_at <= CURRENT_TIMESTAMP AND ends_at > CURRENT_TIMESTAMP
  `;
  const multiplier = Number(act?.multiplier ?? 1);
  await tx`
    UPDATE battle_rooms SET status = 'completed', winner_id = ${winner},
       current_question = 5, finished_at = CURRENT_TIMESTAMP WHERE id = ${roomId}
  `;
  for (const playerId of [hostId, guestId]) {
    const won = playerId === winner;
    const points = Math.floor((won ? 100 : 50) * multiplier + 0.5);
    const systemPoints = won ? 0 : 10;
    await tx`
      INSERT INTO battle_rewards(room_id, student_id, game_points, system_points, free_wheel_awarded)
      VALUES (${roomId}, ${playerId}, ${points}, ${systemPoints}, ${won})
      ON CONFLICT DO NOTHING
    `;
    await tx`
      INSERT INTO battle_scores(student_id, score, games_played)
      VALUES (${playerId}, ${points}, 1)
      ON CONFLICT (student_id) DO UPDATE
      SET score = battle_scores.score + EXCLUDED.score,
          games_played = battle_scores.games_played + 1
    `;
  }
}

async function advanceBattle(tx: TxSql, room: Record<string, unknown>): Promise<void> {
  if (room.status !== "active") return;
  const roomId = Number(room.id);
  const hostId = Number(room.host_id);
  const guestId = Number(room.guest_id);
  const now = new Date();
  const roundStart = room.round_started_at ? new Date(String(room.round_started_at)) : null;

  let allAnswers = await tx<Array<{ question_index: number; student_id: number }>>`
    SELECT question_index, student_id FROM battle_answers WHERE room_id = ${roomId}
  `;

  // In self-paced async PvP mode, if the overall match window (120s) expires, fill missing rows & settle
  if (roundStart && now.getTime() - roundStart.getTime() >= BATTLE_ASYNC_MATCH_MAX_MS) {
    const existingKeys = new Set(allAnswers.map((a) => `${a.question_index}:${a.student_id}`));
    for (let qIdx = 0; qIdx < 5; qIdx++) {
      for (const pid of [hostId, guestId]) {
        if (!existingKeys.has(`${qIdx}:${pid}`)) {
          await tx`
            INSERT INTO battle_answers(room_id, question_index, student_id, response, is_correct, elapsed_ms)
            VALUES (${roomId}, ${qIdx}, ${pid}, '', FALSE, ${BATTLE_ROUND_TIMEOUT_MS})
            ON CONFLICT DO NOTHING
          `;
        }
      }
    }
    allAnswers = await tx<Array<{ question_index: number; student_id: number }>>`
      SELECT question_index, student_id FROM battle_answers WHERE room_id = ${roomId}
    `;
  }

  const hostCount = allAnswers.filter((a) => Number(a.student_id) === hostId).length;
  const guestCount = allAnswers.filter((a) => Number(a.student_id) === guestId).length;
  if (hostCount >= 5 && guestCount >= 5) {
    await settleBattle(tx, room);
  }
}

async function buildBattleStateResponse(tx: TxSql, room: Record<string, unknown>, studentId: number) {
  const roomId = Number(room.id);
  const questions = (room.questions as BattleQuestion[]) || [];
  const hostId = Number(room.host_id);
  const guestId = room.guest_id !== null ? Number(room.guest_id) : null;
  const opponentId = studentId === hostId ? (guestId ?? -1) : hostId;
  const allAnswers = await tx<
    Array<{
      question_index: number;
      student_id: number;
      response: string;
      is_correct: boolean;
      elapsed_ms: number;
      pass_card_used: boolean;
    }>
  >`
    SELECT question_index, student_id, response, is_correct, elapsed_ms, pass_card_used
    FROM battle_answers WHERE room_id = ${roomId}
    ORDER BY question_index
  `;
  const myAnswers = allAnswers.filter((a) => Number(a.student_id) === studentId);
  const oppAnswers = allAnswers.filter((a) => Number(a.student_id) === opponentId);
  const roundScores = computeRoundScores([hostId, opponentId], allAnswers);

  const sanitizedQuestions =
    room.status === "active" || room.status === "completed"
      ? questions.map((q) => ({
          prompt: q.prompt,
          options: q.options,
          category: q.category,
          difficulty: q.difficulty,
        }))
      : [];

  const ownSubmitted = myAnswers.length >= 5;
  const completed = room.status === "completed";

  const breakdown =
    ownSubmitted || completed
      ? questions.map((q, idx) => {
          const mine = myAnswers.find((a) => a.question_index === idx);
          const opp = completed ? oppAnswers.find((a) => a.question_index === idx) : undefined;
          let roundWinner: "me" | "opponent" | "tie" | null = null;
          if (completed && mine && opp) {
            if (mine.is_correct && !opp.is_correct) roundWinner = "me";
            else if (opp.is_correct && !mine.is_correct) roundWinner = "opponent";
            else if (mine.is_correct && opp.is_correct) {
              roundWinner =
                mine.elapsed_ms < opp.elapsed_ms
                  ? "me"
                  : opp.elapsed_ms < mine.elapsed_ms
                  ? "opponent"
                  : "tie";
            } else {
              roundWinner = "tie";
            }
          }
          return {
            question_index: idx,
            prompt: q.prompt,
            correct_answer: completed ? q.answer : null,
            my_response: mine?.response || "",
            my_correct: Boolean(mine?.is_correct),
            my_elapsed_ms: Number(mine?.elapsed_ms ?? 0),
            my_pass_used: Boolean(mine?.pass_card_used),
            opp_response: completed ? opp?.response || "" : null,
            opp_correct: completed ? Boolean(opp?.is_correct) : null,
            opp_elapsed_ms: completed ? Number(opp?.elapsed_ms ?? 0) : null,
            opp_pass_used: completed ? Boolean(opp?.pass_card_used) : false,
            round_winner: roundWinner,
          };
        })
      : [];

  const [info] = await tx<Array<Record<string, unknown>>>`
    SELECT host_user.display_name AS host_name,
           guest_user.display_name AS guest_name,
           reward.game_points, reward.system_points, reward.free_wheel_awarded
    FROM users host_user
    LEFT JOIN users guest_user ON guest_user.id = ${guestId}
    LEFT JOIN battle_rewards reward ON reward.room_id = ${roomId} AND reward.student_id = ${studentId}
    WHERE host_user.id = ${hostId}
  `;
  const myReward =
    info?.game_points !== null && info?.game_points !== undefined
      ? {
          game_points: Number(info.game_points),
          system_points: Number(info.system_points),
          free_wheel_awarded: Boolean(info.free_wheel_awarded),
        }
      : null;

  const myStats = ownSubmitted ? computePlayerBattleStats(myAnswers, roundScores[studentId] ?? 0) : null;
  const oppStats = completed ? computePlayerBattleStats(oppAnswers, roundScores[opponentId] ?? 0) : null;

  return {
    id: roomId,
    mode: room.mode,
    status: room.status,
    current_question: Number(room.current_question || 0),
    question: sanitizedQuestions[0] ?? null,
    questions: sanitizedQuestions,
    own_answer: null,
    opponent_answer: null,
    own_submitted: ownSubmitted,
    opponent_answered_count: oppAnswers.length,
    remaining_ms: BATTLE_ROUND_TIMEOUT_MS,
    round_timeout_ms: BATTLE_ROUND_TIMEOUT_MS,
    reveal_remaining_ms: 0,
    phase: completed ? "completed" : ownSubmitted ? "calculating" : "question",
    correct_answer: null,
    reveal_until: null,
    host_id: hostId,
    guest_id: guestId,
    winner_id: room.winner_id !== null ? Number(room.winner_id) : null,
    host_name: info?.host_name || "玩家",
    guest_name: info?.guest_name || null,
    my_reward: myReward,
    my_round_wins: roundScores[studentId] ?? 0,
    opponent_round_wins: roundScores[opponentId] ?? 0,
    my_stats: myStats,
    opponent_stats: oppStats,
    breakdown,
    is_boss: false,
  };
}

async function getBattleState(tx: TxSql, roomId: number, studentId: number) {
  let [room] = await tx<Array<Record<string, unknown>>>`
    SELECT * FROM battle_rooms WHERE id = ${roomId}
      AND (host_id = ${studentId} OR guest_id = ${studentId}) FOR UPDATE
  `;
  if (!room) throw new ApiError(404, "找不到這場對戰。");
  await advanceBattle(tx, room);
  [room] = await tx<Array<Record<string, unknown>>>`
    SELECT * FROM battle_rooms WHERE id = ${roomId}
  `;
  return buildBattleStateResponse(tx, room, studentId);
}

async function getBattleStateFast(db: ReturnType<typeof postgres>, roomId: number, studentId: number) {
  const [room] = await db<Array<Record<string, unknown>>>`
    SELECT * FROM battle_rooms WHERE id = ${roomId}
      AND (host_id = ${studentId} OR guest_id = ${studentId})
  `;
  if (!room) throw new ApiError(404, "找不到這場對戰。");

  const nowMs = Date.now();
  const isStaleHour =
    (room.status === "waiting" || room.status === "active") &&
    room.created_at &&
    nowMs - new Date(String(room.created_at)).getTime() > 3600 * 1000;

  let needsAdvance = Boolean(isStaleHour);
  if (!needsAdvance && room.status === "active") {
    const [cnt] = await db<Array<{ total: string | number }>>`
      SELECT COUNT(*) AS total FROM battle_answers WHERE room_id = ${roomId}
    `;
    const ansCount = Number(cnt?.total ?? 0);
    const roundStartMs = room.round_started_at ? new Date(String(room.round_started_at)).getTime() : 0;
    if (ansCount >= 10 || (roundStartMs > 0 && nowMs - roundStartMs >= BATTLE_ASYNC_MATCH_MAX_MS)) {
      needsAdvance = true;
    }
  }

  if (needsAdvance) {
    return db.begin(async (tx) => {
      await expireBattleRooms(tx, { roomId });
      return getBattleState(tx, roomId, studentId);
    });
  }

  return buildBattleStateResponse(db as unknown as TxSql, room, studentId);
}

/* =====================================================================
   Word City Helpers
   ===================================================================== */
function hexDistance(x1: number, y1: number, x2: number, y2: number): number {
  return Math.max(Math.abs(x1 - x2), Math.abs(y1 - y2), Math.abs(x1 + y1 - x2 - y2));
}

async function lockWordCityMap(tx: TxSql): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(1128485715)`;
}

async function seedWordCityLand(tx: TxSql, studentId: number): Promise<Array<[number, number]>> {
  await lockWordCityMap(tx);
  const allTiles = await tx<Array<{ x: number; y: number; owner_id: number | null }>>`
    SELECT x, y, owner_id FROM word_city_tiles
  `;
  const occupied = new Set(allTiles.map((t) => `${t.x},${t.y}`));
  const otherTiles = allTiles.filter((t) => t.owner_id !== null && Number(t.owner_id) !== studentId);

  const shapes: Array<Array<[number, number]>> = [
    [[0, 0], [1, 0], [0, 1]],
    [[0, 0], [-1, 0], [0, -1]],
    [[0, 0], [1, -1], [0, -1]],
    [[0, 0], [-1, 1], [1, 0]],
  ];

  // Expand search bands outward from lively center, picking randomly among valid empty 3-tile clusters
  const radiusBands = [18, 40, 98];
  for (const maxR of radiusBands) {
    const farCandidates: Array<Array<[number, number]>> = [];
    const midCandidates: Array<Array<[number, number]>> = [];
    const anyCandidates: Array<Array<[number, number]>> = [];

    for (let x = -maxR; x <= maxR; x++) {
      for (let y = -maxR; y <= maxR; y++) {
        if (Math.max(Math.abs(x), Math.abs(y), Math.abs(x + y)) > maxR) continue;
        for (const shape of shapes) {
          const positions: Array<[number, number]> = shape.map(([dx, dy]) => [x + dx, y + dy]);
          if (
            positions.some(
              ([px, py]) => px < -100 || px > 100 || py < -100 || py > 100 || occupied.has(`${px},${py}`)
            )
          ) {
            continue;
          }
          let minOtherDist = 999;
          for (const [px, py] of positions) {
            for (const ot of otherTiles) {
              const d = hexDistance(px, py, ot.x, ot.y);
              if (d < minOtherDist) minOtherDist = d;
              if (minOtherDist <= 2) break;
            }
            if (minOtherDist <= 2) break;
          }
          if (minOtherDist >= 5) farCandidates.push(positions);
          else if (minOtherDist >= 3) midCandidates.push(positions);
          else anyCandidates.push(positions);
        }
      }
    }

    const pool =
      farCandidates.length > 0
        ? farCandidates
        : midCandidates.length > 0
        ? midCandidates
        : anyCandidates;

    if (pool.length > 0) {
      const chosen = pool[crypto.randomInt(0, pool.length)];
      for (const [px, py] of chosen) {
        await tx`INSERT INTO word_city_tiles(x, y, owner_id, hp) VALUES (${px}, ${py}, ${studentId}, 3)`;
      }
      return chosen;
    }
  }
  throw new ApiError(409, "地圖沒有可用的重生空地。");
}

async function restoreEliminatedWordCityPlayers(tx: TxSql, formerOwners: Set<number>): Promise<void> {
  for (const ownerId of formerOwners) {
    const owned = await tx`SELECT 1 FROM word_city_tiles WHERE owner_id = ${ownerId} LIMIT 1`;
    if (owned.length === 0) {
      await seedWordCityLand(tx, ownerId);
    }
  }
}

/* =====================================================================
   Auth & Route Handlers
   ===================================================================== */
async function handleHealth(): Promise<Response> {
  return jsonResponse({
    status: "ok",
    app: "ccss-game-arena",
    ccss_origin: getCcssOrigin(),
    database_configured: Boolean(getDb()),
  });
}

async function handleAuthMe(request: Request): Promise<Response> {
  const sessionUser = getSessionUser(request);
  if (!sessionUser) return jsonResponse({ user: null, ccss_origin: getCcssOrigin() }, 401);

  const db = getDb();
  if (db) {
    const [row] = await db<
      Array<{
        id: number;
        username: string;
        display_name: string;
        role: string;
        email: string | null;
        is_active: boolean;
        rainbow_name: boolean | null;
        is_anonymous: boolean | null;
      }>
    >`
      SELECT id, username, display_name, role, email, is_active, rainbow_name, is_anonymous
      FROM users WHERE id = ${Number(sessionUser.id)} LIMIT 1
    `;
    if (!row || !row.is_active) {
      return jsonResponse(
        { user: null, ccss_origin: getCcssOrigin() },
        401,
        { "Set-Cookie": clearSessionCookieHeader(request) }
      );
    }
    const freshUser: GameUser = {
      id: Number(row.id),
      username: row.username,
      display_name: row.display_name,
      role: row.role,
      email: row.email || undefined,
      rainbow_name: Boolean(row.rainbow_name),
      is_anonymous: Boolean(row.is_anonymous),
      auth_source: sessionUser.auth_source || "ccss-db",
    };
    const refreshedToken = signSession(freshUser);
    return jsonResponse({ user: freshUser, ccss_origin: getCcssOrigin() }, 200, {
      "Set-Cookie": makeSessionCookieHeader(refreshedToken, request),
    });
  }
  return jsonResponse({ user: sessionUser, ccss_origin: getCcssOrigin() });
}

async function handleAuthLogout(request: Request): Promise<Response> {
  return jsonResponse({ ok: true }, 200, { "Set-Cookie": clearSessionCookieHeader(request) });
}

async function handleAuthSsoVerify(request: Request): Promise<Response> {
  const body = await readJsonBody<{ token?: unknown; main_url?: unknown }>(request);
  const ssoToken = String(body.token ?? "").trim();
  if (!ssoToken || ssoToken.length > 4096) {
    throw new ApiError(400, "缺少有效的 CCSS SSO 權杖。");
  }

  let verifiedUserId: number | null = null;
  let fallbackClaim: GameUser | null = null;

  // 1. Fast local verification when shared CCSS_SESSION_SECRET is configured
  const localClaims = verifyItsDangerousSsoToken(ssoToken, 600);
  if (localClaims) {
    verifiedUserId = Number(localClaims.user_id);
  } else {
    // 2. Upstream verify against validated main_url / CCSS_ORIGIN with timeout
    const requestedOrigin = normalizeAllowedMainOrigin(body.main_url);
    const defaultOrigin = getCcssOrigin();
    const candidates = requestedOrigin && requestedOrigin !== defaultOrigin
      ? [requestedOrigin, defaultOrigin]
      : [defaultOrigin];

    let lastStatus = 503;
    let lastDetail = "無法連線至 CCSS 主站驗證 SSO 登入，請重新從主站連動。";

    for (const origin of candidates) {
      const upstream = await fetch(`${origin}/api/auth/sso-verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: ssoToken }),
        signal: AbortSignal.timeout(8000),
      }).catch(() => null);
      if (!upstream) continue;
      const payload = (await upstream.json().catch(() => ({}))) as { user?: GameUser; detail?: string };
      if (upstream.ok && payload.user && Number(payload.user.id) > 0) {
        verifiedUserId = Number(payload.user.id);
        fallbackClaim = {
          id: Number(payload.user.id),
          username: payload.user.username,
          display_name: payload.user.display_name,
          role: payload.user.role,
          email: payload.user.email,
          rainbow_name: Boolean(payload.user.rainbow_name),
          is_anonymous: Boolean(payload.user.is_anonymous),
          auth_source: "ccss-sso",
        };
        break;
      }
      lastStatus = upstream.status >= 400 ? upstream.status : 401;
      lastDetail = payload.detail || "CCSS 單一登入憑證已過期，請重新從主站連線。";
    }

    if (!verifiedUserId) {
      return jsonResponse(
        { detail: lastDetail },
        lastStatus,
        { "Set-Cookie": clearSessionCookieHeader(request) }
      );
    }
  }

  // 3. Authoritative live DB lookup in shared Supabase PostgreSQL so Word City / Wallet ID is exact
  let user: GameUser | null = fallbackClaim;
  const db = getDb();
  if (db) {
    const [row] = await db<
      Array<{
        id: number;
        username: string;
        display_name: string;
        role: string;
        email: string | null;
        is_active: boolean;
        rainbow_name: boolean | null;
        is_anonymous: boolean | null;
      }>
    >`
      SELECT id, username, display_name, role, email, is_active, rainbow_name, is_anonymous
      FROM users WHERE id = ${verifiedUserId} LIMIT 1
    `;
    if (!row || !row.is_active) {
      return jsonResponse(
        { detail: "找不到對應的啟用中 CCSS 帳號，請確認主站登入身分。" },
        401,
        { "Set-Cookie": clearSessionCookieHeader(request) }
      );
    }
    user = {
      id: Number(row.id),
      username: row.username,
      display_name: row.display_name,
      role: row.role,
      email: row.email || undefined,
      rainbow_name: Boolean(row.rainbow_name),
      is_anonymous: Boolean(row.is_anonymous),
      auth_source: "ccss-sso",
    };
  }

  if (!user) {
    return jsonResponse(
      { detail: "SSO 驗證完成，但尚未設定資料庫連線。" },
      503,
      { "Set-Cookie": clearSessionCookieHeader(request) }
    );
  }

  const token = signSession(user);
  return jsonResponse({ user, source: "ccss-sso" }, 200, {
    "Set-Cookie": makeSessionCookieHeader(token, request),
  });
}

async function handleAuthLogin(request: Request): Promise<Response> {
  const body = await readJsonBody<{ username?: unknown; password?: unknown }>(request);
  const username = String(body.username ?? "").trim();
  const password = String(body.password ?? "");
  if (!username || username.length > 254 || /\s/.test(username) || !password || password.length > 1024) {
    throw new ApiError(400, "請輸入有效的 CCSS 本站帳號與密碼。");
  }
  const sql = requireDb();
  const rows = await sql<
    Array<{
      id: number;
      username: string;
      display_name: string;
      role: string;
      email: string | null;
      password_hash: string;
      is_active: boolean;
      email_verified: boolean | null;
      rainbow_name: boolean | null;
      is_anonymous: boolean | null;
    }>
  >`
    SELECT id, username, display_name, role, email, password_hash, is_active,
           email_verified, rainbow_name, is_anonymous
    FROM users
    WHERE LOWER(username) = LOWER(${username}) OR LOWER(email) = LOWER(${username})
    ORDER BY CASE WHEN LOWER(username) = LOWER(${username}) THEN 0 ELSE 1 END
    LIMIT 1
  `;
  const row = rows[0];
  if (!row || !row.is_active || !verifyCcssPassword(password, row.password_hash)) {
    throw new ApiError(401, "帳號或密碼錯誤。");
  }
  if (row.email_verified === false) {
    throw new ApiError(403, "此帳號信箱尚未驗證，請先至 CCSS 主站完成信箱驗證。");
  }
  const user: GameUser = {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    role: row.role,
    email: row.email || undefined,
    rainbow_name: Boolean(row.rainbow_name),
    is_anonymous: Boolean(row.is_anonymous),
    auth_source: "ccss-db",
  };
  const token = signSession(user);
  return jsonResponse({ user, source: "ccss-db" }, 200, {
    "Set-Cookie": makeSessionCookieHeader(token, request),
  });
}

async function handleGamesBootstrap(request: Request): Promise<Response> {
  const user = requireStudent(request);
  const db = requireDb();
  const result = await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${user.id})`;
    await ensureBossBattleTable(tx);
    await expireBattleRooms(tx, { studentId: user.id });
    await initializeGameWallet(tx, user.id);

    const [activeBossRow] = await tx<Array<Record<string, unknown>>>`
      SELECT * FROM battle_boss_rooms
      WHERE student_id = ${user.id} AND status = 'active'
      ORDER BY id DESC LIMIT 1
    `;
    const activeBossBattle = activeBossRow
      ? formatBossBattleState(activeBossRow, user.display_name || user.username)
      : null;

    const battles = await tx`
      SELECT r.id, r.mode, r.status, r.host_id, r.guest_id, r.created_at,
             h.display_name AS host_name, g.display_name AS guest_name
      FROM battle_rooms r
      JOIN users h ON h.id = r.host_id
      LEFT JOIN users g ON g.id = r.guest_id
      WHERE r.host_id = ${user.id} OR r.guest_id = ${user.id}
      ORDER BY r.id DESC LIMIT 20
    `;
    const openRooms = await tx`
      SELECT r.id, r.mode, r.host_id, r.created_at, u.display_name AS host_name
      FROM battle_rooms r JOIN users u ON u.id = r.host_id
      WHERE r.status = 'waiting' AND r.host_id <> ${user.id}
        AND r.created_at > CURRENT_TIMESTAMP - INTERVAL '1 hour'
      ORDER BY r.created_at LIMIT 50
    `;
    const wallet = await gameWalletBalance(tx, user.id);
    const score = await studentScore(tx, user.id);
    const shopBal = await shopBalance(tx, user.id, score);
    const wheelBd = await freeWheelBreakdown(tx, user.id);
    const ownedBadgeRows = await tx<Array<{ badge_key: string }>>`
      SELECT badge_key FROM student_badges
      WHERE student_id = ${user.id} AND badge_type = 'animal'
    `;
    const recentSpins = await tx<Array<Record<string, unknown>>>`
      SELECT id, wheel_type, points_spent, shop_points_spent, points_awarded, badge_key, created_at
      FROM wheel_spins WHERE student_id = ${user.id}
      ORDER BY id DESC LIMIT 8
    `;

    const themes = await tx`
      SELECT id, name, description, background_color, text_color, price
      FROM grid_themes WHERE is_active = TRUE ORDER BY id
    `;
    const purchases = await tx`
      SELECT id, product_key, status, expires_at, purchased_at
      FROM shop_purchases WHERE student_id = ${user.id}
        AND (status IN ('inventory', 'owned') OR (status = 'active' AND expires_at > CURRENT_TIMESTAMP))
      ORDER BY id
    `;
    const [spinCredit] = await tx<Array<{ available_spins: number }>>`
      SELECT available_spins FROM grid_reward_spin_credits WHERE student_id = ${user.id}
    `;

    // Auto-reset idle boards (> 3 days)
    await tx`
      DELETE FROM grid_cells WHERE board_id IN (
        SELECT id FROM grid_boards WHERE last_move_at < CURRENT_TIMESTAMP - INTERVAL '3 days'
      )
    `;
    await tx`
      UPDATE grid_boards SET round_number = round_number + 1,
        completed_lines = 0, last_move_at = CURRENT_TIMESTAMP
      WHERE last_move_at < CURRENT_TIMESTAMP - INTERVAL '3 days'
    `;
    const [usedRow] = await tx<Array<{ count: string | number }>>`
      SELECT COUNT(*) AS count FROM grid_wallet_claims
      WHERE student_id = ${user.id} AND submitted_at >=
        (date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei')
    `;
    const boardRows = await tx<Array<{ id: number; round_number: number; completed_lines: number }>>`
      SELECT id, round_number, completed_lines FROM grid_boards ORDER BY id
    `;
    const boards = [];
    for (const b of boardRows) {
      const cells = await tx`
        SELECT c.cell_index, c.display_name, c.student_id, c.filled_by_rainbow,
               t.background_color, t.text_color
        FROM grid_cells c LEFT JOIN grid_themes t ON t.id = c.theme_id
        WHERE c.board_id = ${b.id} ORDER BY c.cell_index
      `;
      boards.push({ ...b, cells });
    }

    const [citySettings] = await tx<Array<Record<string, unknown>>>`
      SELECT enabled, teleport_cost, max_multiplier, max_affected_tiles, bomb_range
      FROM word_city_settings WHERE id = 1
    `;
    await tx`INSERT INTO word_city_players(student_id) VALUES (${user.id}) ON CONFLICT DO NOTHING`;
    let cityTiles = await tx<Array<Record<string, unknown>>>`
      SELECT t.x, t.y, t.owner_id, t.hp, t.mine_barrier,
             COALESCE(p.color, '#aeb7c2') AS color, u.display_name
      FROM word_city_tiles t
      LEFT JOIN word_city_players p ON p.student_id = t.owner_id
      LEFT JOIN users u ON u.id = t.owner_id
      ORDER BY t.x, t.y
    `;
    let freshlySpawnedCoords: Array<[number, number]> = [];
    if (!cityTiles.some((t) => Number(t.owner_id) === user.id)) {
      freshlySpawnedCoords = await seedWordCityLand(tx, user.id);
      cityTiles = await tx<Array<Record<string, unknown>>>`
        SELECT t.x, t.y, t.owner_id, t.hp, t.mine_barrier,
               COALESCE(p.color, '#aeb7c2') AS color, u.display_name
        FROM word_city_tiles t
        LEFT JOIN word_city_players p ON p.student_id = t.owner_id
        LEFT JOIN users u ON u.id = t.owner_id
        ORDER BY t.x, t.y
      `;
    }
    const [player] = await tx`SELECT color FROM word_city_players WHERE student_id = ${user.id}`;
    const mineChallenges = await tx<Array<{ id: number; mine_positions: Array<[number, number]>; questions: BattleQuestion[] }>>`
      SELECT id, mine_positions, questions FROM word_city_mine_challenges
      WHERE student_id = ${user.id} AND status = 'pending' ORDER BY id
    `;

    return {
      wallet_balance: wallet,
      system_score: score,
      shop_balance: shopBal,
      free_wheel_count: wheelBd.total,
      free_wheel_breakdown: {
        battle: wheelBd.battle,
        grid_and_boss: wheelBd.grid_and_boss,
        streak: wheelBd.streak,
      },
      owned_animal_badges: ownedBadgeRows.map((b) => b.badge_key),
      recent_spins: recentSpins,
      battles,
      open_battles: openRooms,
      bosses: BOSS_PROFILES,
      active_boss_battle: activeBossBattle,
      themes,
      purchases,
      boards,
      grid_used_today: Number(usedRow?.count ?? 0),
      grid_reward_spins: Number(spinCredit?.available_spins ?? 0),
      city: {
        tiles: cityTiles.map((t) => ({
          ...t,
          x: Number(t.x),
          y: Number(t.y),
          owner_id: t.owner_id === null || t.owner_id === undefined ? null : Number(t.owner_id),
          hp: Number(t.hp),
          mine_barrier: Boolean(t.mine_barrier),
        })),
        settings: citySettings,
        player: player ?? null,
        spawned_tiles: freshlySpawnedCoords,
        mine_challenges: mineChallenges.map((c) => ({
          id: c.id,
          mine_positions: c.mine_positions,
          questions: (c.questions || []).map(({ answer: _ans, ...rest }) => rest),
        })),
      },
    };
  });
  return jsonResponse(result);
}

/* =====================================================================
   Main Router
   ===================================================================== */
export async function handleApiRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const pathParam = url.searchParams.get("__path");
  const apiPath = pathParam
    ? `/api/${pathParam.replace(/^\/+/, "").replace(/\/+$/, "")}`
    : url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  try {
    if (apiPath === "/api/health" && method === "GET") return await handleHealth();
    if (apiPath === "/api/auth/me" && method === "GET") return await handleAuthMe(request);
    if (apiPath === "/api/auth/logout" && method === "POST") return await handleAuthLogout(request);
    if (apiPath === "/api/auth/sso-verify" && method === "POST") return await handleAuthSsoVerify(request);
    if (apiPath === "/api/auth/login" && method === "POST") return await handleAuthLogin(request);
    if (apiPath === "/api/games" && method === "GET") return await handleGamesBootstrap(request);

    if (apiPath === "/api/wheel/spin" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ request_id?: string; mode?: string }>(request);
      const requestId = String(body.request_id || "").trim();
      if (requestId.length < 16 || requestId.length > 128) {
        throw new ApiError(400, "轉盤請求識別碼無效，請重試。");
      }
      const mode = String(body.mode || "badge").trim().toLowerCase();
      if (mode !== "badge" && mode !== "points") {
        throw new ApiError(400, "無效的轉盤模式。");
      }
      const db = requireDb();
      const spinRes = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        const [previous] = await tx<Array<Record<string, unknown>>>`
          SELECT id, wheel_type, points_spent, shop_points_spent, points_awarded, badge_key, created_at
          FROM wheel_spins WHERE student_id = ${user.id} AND request_id = ${requestId}
        `;
        if (previous) {
          const score = await studentScore(tx, user.id);
          const shopBal = await shopBalance(tx, user.id, score);
          const bd = await freeWheelBreakdown(tx, user.id);
          const animalBadge = previous.badge_key
            ? ANIMAL_BADGES.find((b) => b.badge_key === String(previous.badge_key)) ?? null
            : null;
          return {
            ...previous,
            wheel_mode: mode,
            score,
            system_score: score,
            shop_balance: shopBal,
            free_wheel_count: bd.total,
            free_wheel_breakdown: {
              battle: bd.battle,
              grid_and_boss: bd.grid_and_boss,
              streak: bd.streak,
            },
            animal_badge: animalBadge,
          };
        }

        const score = await studentScore(tx, user.id);
        const [battleFree] = await tx<Array<{ room_id: number }>>`
          SELECT br.room_id FROM battle_rewards br
          WHERE br.student_id = ${user.id} AND br.free_wheel_awarded = TRUE
            AND NOT EXISTS (
              SELECT 1 FROM wheel_spins ws
              WHERE ws.student_id = br.student_id AND ws.wheel_type = 'battle' AND ws.battle_id = br.room_id
            )
          ORDER BY br.room_id LIMIT 1 FOR UPDATE
        `;
        const [gridCredit] = !battleFree
          ? await tx<Array<{ available_spins: number }>>`
              SELECT available_spins FROM grid_reward_spin_credits
              WHERE student_id = ${user.id} AND available_spins > 0 FOR UPDATE
            `
          : [];
        const [streakFree] =
          !battleFree && !gridCredit
            ? await tx<Array<{ streak_day: number }>>`
                SELECT r.streak_day FROM daily_login_rewards r
                WHERE r.student_id = ${user.id} AND r.free_wheel_awarded = TRUE
                  AND NOT EXISTS (
                    SELECT 1 FROM wheel_spins w
                    WHERE w.student_id = r.student_id AND w.wheel_type = 'streak' AND w.streak_day = r.streak_day
                  )
                ORDER BY r.login_date LIMIT 1 FOR UPDATE
              `
            : [];

        const [earnedRow] = await tx<Array<{ score: string | number }>>`
          SELECT COALESCE(SUM(points), 0) AS score FROM (
            SELECT MAX(COALESCE(earned_points, 0)) AS points
            FROM attempts WHERE student_id = ${user.id} GROUP BY question_id
          ) best
        `;
        const earned = Number(earnedRow?.score ?? 0);
        const [msRow] = await tx<Array<{ count: string | number }>>`
          SELECT COUNT(*) AS count FROM wheel_spins
          WHERE student_id = ${user.id} AND wheel_type = 'milestone'
        `;
        const milestone = (Number(msRow?.count ?? 0) + 1) * 1000;

        let wheelType = "standard";
        let spent = 0;
        let shopSpent = 0;
        let points = pickRandomChoice([10, 20, 30, 40, 50]);

        if (battleFree) {
          wheelType = "battle";
        } else if (gridCredit) {
          await tx`
            UPDATE grid_reward_spin_credits
            SET available_spins = available_spins - 1
            WHERE student_id = ${user.id} AND available_spins > 0
          `;
          wheelType = "grid";
        } else if (streakFree) {
          wheelType = "streak";
        } else if (mode === "badge") {
          const shopBal = await shopBalance(tx, user.id, score);
          if (shopBal < 150) {
            throw new ApiError(400, `商店積分不足 150 分（目前 ${shopBal} 分），且目前沒有免費轉盤。`);
          }
          wheelType = earned >= milestone ? "milestone" : "standard";
          shopSpent = 150;
          points = pickRandomChoice(wheelType === "milestone" ? [30, 40, 50, 60, 70] : [10, 20, 30, 40, 50]);
        } else {
          if (score < 40) {
            throw new ApiError(400, `系統積分不足 40 分（目前 ${score} 分），且目前沒有免費轉盤。`);
          }
          wheelType = earned >= milestone ? "milestone" : "standard";
          spent = 40;
          points = pickRandomChoice(wheelType === "milestone" ? [30, 40, 50, 60, 70] : [10, 20, 30, 40, 50]);
        }

        let badgeKey: string | null = null;
        let awardedAnimalBadge: Record<string, unknown> | null = null;
        if (mode === "badge") {
          const ownedRows = await tx<Array<{ badge_key: string }>>`
            SELECT badge_key FROM student_badges
            WHERE student_id = ${user.id} AND badge_type = 'animal'
          `;
          const ownedSet = new Set(ownedRows.map((r) => r.badge_key));
          const available = ANIMAL_BADGES.filter((b) => !ownedSet.has(b.badge_key));
          if (available.length > 0 && crypto.randomInt(0, 6) === 0) {
            const candidate = pickRandomChoice(available);
            const [insertedBadge] = await tx<Array<{ earned_at: string }>>`
              INSERT INTO student_badges(student_id, badge_key, badge_type, badge_value)
              VALUES (${user.id}, ${candidate.badge_key}, 'animal', ${candidate.badge_value})
              ON CONFLICT (student_id, badge_key) DO NOTHING
              RETURNING earned_at
            `;
            if (insertedBadge) {
              badgeKey = candidate.badge_key;
              points = 0;
              awardedAnimalBadge = { ...candidate, earned_at: insertedBadge.earned_at };
            }
          }
        }

        const [insertedSpin] = await tx<Array<Record<string, unknown>>>`
          INSERT INTO wheel_spins(
            student_id, request_id, wheel_type, score_milestone, streak_day,
            battle_id, points_spent, shop_points_spent, points_awarded, badge_key
          )
          VALUES (
            ${user.id}, ${requestId}, ${wheelType},
            ${wheelType === "milestone" ? milestone : null},
            ${streakFree ? streakFree.streak_day : null},
            ${battleFree ? battleFree.room_id : null},
            ${spent}, ${shopSpent}, ${points}, ${badgeKey}
          )
          RETURNING id, wheel_type, points_spent, shop_points_spent, points_awarded, badge_key, created_at
        `;

        const nextScore = await studentScore(tx, user.id);
        const nextShopBal = await shopBalance(tx, user.id, nextScore);
        const nextBd = await freeWheelBreakdown(tx, user.id);
        return {
          ...insertedSpin,
          wheel_mode: mode,
          score: nextScore,
          system_score: nextScore,
          shop_balance: nextShopBal,
          free_wheel_count: nextBd.total,
          free_wheel_breakdown: {
            battle: nextBd.battle,
            grid_and_boss: nextBd.grid_and_boss,
            streak: nextBd.streak,
          },
          animal_badge: awardedAnimalBadge,
        };
      });
      return jsonResponse(spinRes);
    }

    // Battle endpoints
    if (apiPath === "/api/battles/open" && method === "GET") {
      const user = requireStudent(request);
      const db = requireDb();
      const openRooms = await db`
        SELECT r.id, r.mode, r.host_id, r.created_at, u.display_name AS host_name
        FROM battle_rooms r JOIN users u ON u.id = r.host_id
        WHERE r.status = 'waiting' AND r.host_id <> ${user.id}
          AND r.created_at > CURRENT_TIMESTAMP - INTERVAL '1 hour'
        ORDER BY r.created_at LIMIT 50
      `;
      return jsonResponse({ open_battles: openRooms });
    }

    if (apiPath === "/api/battles/boss" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ boss_id?: string; mode?: string }>(request);
      const boss = findBossProfile(String(body.boss_id || ""));
      if (!boss) throw new ApiError(400, "找不到指定的機器人 Boss 難度。");
      const mode = String(body.mode || "question_bank");
      const db = requireDb();
      const state = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        await ensureBossBattleTable(tx);
        await initializeGameWallet(tx, user.id);
        await tx`
          UPDATE battle_boss_rooms SET status = 'cancelled', finished_at = CURRENT_TIMESTAMP
          WHERE student_id = ${user.id} AND status = 'active'
        `;
        const questions = await buildBattleQuestions(tx, mode);
        const bossPlan = buildBossPlan(questions, boss);
        const [room] = await tx<Array<Record<string, unknown>>>`
          INSERT INTO battle_boss_rooms(student_id, boss_id, mode, questions, boss_plan)
          VALUES (${user.id}, ${boss.id}, ${mode}, ${tx.json(questions as never)}, ${tx.json(bossPlan as never)})
          RETURNING *
        `;
        return formatBossBattleState(room, user.display_name || user.username);
      });
      return jsonResponse(state);
    }

    const bossStateMatch = apiPath.match(/^\/api\/battles\/boss\/(\d+)$/);
    if (bossStateMatch && method === "GET") {
      const user = requireStudent(request);
      const roomId = Number(bossStateMatch[1]);
      const db = requireDb();
      const state = await db.begin(async (tx) => {
        await ensureBossBattleTable(tx);
        const [room] = await tx<Array<Record<string, unknown>>>`
          SELECT * FROM battle_boss_rooms WHERE id = ${roomId} AND student_id = ${user.id}
        `;
        if (!room) throw new ApiError(404, "找不到這場 Boss 對戰。");
        return formatBossBattleState(room, user.display_name || user.username);
      });
      return jsonResponse(state);
    }

    const bossAnswerMatch = apiPath.match(/^\/api\/battles\/boss\/(\d+)\/(answer|pass)$/);
    if (bossAnswerMatch && method === "POST") {
      const user = requireStudent(request);
      const roomId = Number(bossAnswerMatch[1]);
      const actionType = bossAnswerMatch[2];
      const body = await readJsonBody<{
        response?: string;
        question_index?: number;
        client_elapsed_ms?: number;
      }>(request).catch(() => ({ response: undefined, question_index: undefined, client_elapsed_ms: undefined }));
      const qIdx = body.question_index !== undefined && body.question_index !== null ? Number(body.question_index) : null;
      const db = requireDb();
      const state = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        await ensureBossBattleTable(tx);
        const [room] = await tx<Array<Record<string, unknown>>>`
          SELECT * FROM battle_boss_rooms WHERE id = ${roomId} AND student_id = ${user.id} FOR UPDATE
        `;
        if (!room) throw new ApiError(404, "找不到這場 Boss 對戰。");
        if (room.status !== "active") {
          return formatBossBattleState(room, user.display_name || user.username);
        }
        const currQ = Number(room.current_question);
        if (qIdx !== null && qIdx !== currQ) {
          return formatBossBattleState(room, user.display_name || user.username);
        }
        const questions = (room.questions as BattleQuestion[]) || [];
        const bossPlan = (room.boss_plan as BossPlanEntry[]) || [];
        const answers = [...((room.student_answers as BossStudentAnswerEntry[]) || [])];
        const q = questions[currQ];
        const bot = bossPlan[currQ];
        if (!q || !bot) throw new ApiError(500, "Boss 對戰題目異常。");

        let entry: BossStudentAnswerEntry;
        if (actionType === "pass") {
          const [purchase] = await tx<Array<{ id: number }>>`
            SELECT id FROM shop_purchases WHERE student_id = ${user.id}
              AND product_key = 'battle_pass' AND status = 'inventory'
            ORDER BY id LIMIT 1 FOR UPDATE
          `;
          if (!purchase) throw new ApiError(400, "沒有可使用的 Pass 卡。");
          await tx`UPDATE shop_purchases SET status = 'used', used_at = CURRENT_TIMESTAMP WHERE id = ${purchase.id}`;
          entry = { question_index: currQ, response: "Pass", is_correct: false, elapsed_ms: 0, pass_card_used: true };
        } else {
          const response = String(body.response || "").trim();
          if (!response || response.length > 500) throw new ApiError(400, "請選擇有效答案。");
          if (!q.options.includes(response)) throw new ApiError(400, "答案不在本題選項內。");
          const elapsedMs = computeFairElapsedMs(room.round_started_at, body.client_elapsed_ms);
          entry = {
            question_index: currQ,
            response,
            is_correct: response.toLowerCase() === q.answer.toLowerCase(),
            elapsed_ms: elapsedMs,
            pass_card_used: false,
          };
        }

        answers.push(entry);
        const roundWinner = scoreBossPair(entry, bot);
        const lastReveal = {
          question_index: currQ,
          prompt: q.prompt,
          correct_answer: q.answer,
          own_answer: {
            student_id: user.id,
            response: entry.response,
            is_correct: entry.is_correct,
            elapsed_ms: entry.elapsed_ms,
            pass_card_used: entry.pass_card_used,
          },
          opponent_answer: {
            student_id: -1,
            response: bot.response,
            is_correct: bot.is_correct,
            elapsed_ms: bot.elapsed_ms,
            pass_card_used: false,
          },
          round_winner: roundWinner,
        };

        const boss = findBossProfile(String(room.boss_id)) ?? BOSS_PROFILES[0];
        if (currQ >= 4 || answers.length >= 5) {
          let myWins = 0;
          let oppWins = 0;
          for (const a of answers) {
            const b = bossPlan[a.question_index];
            if (!b) continue;
            const w = scoreBossPair(a, b);
            if (w === "me") myWins += 1;
            else if (w === "opponent") oppWins += 1;
          }
          const winner = myWins > oppWins ? "me" : oppWins > myWins ? "boss" : "tie";
          const won = winner === "me";
          const gamePoints = won ? boss.win_game_points : boss.lose_game_points;
          const shopPoints = won ? boss.win_shop_points : 0;
          let freeWheelAwarded = false;

          await changeGameWallet(
            tx,
            user.id,
            gamePoints,
            `boss_battle:${roomId}`,
            `${won ? "擊敗" : "挑戰"} ${boss.title}·${boss.name}`
          );
          if (shopPoints > 0) {
            await tx`
              INSERT INTO shop_wallet_rewards(student_id, source_key, points)
              VALUES (${user.id}, ${`boss_battle:${roomId}`}, ${shopPoints})
              ON CONFLICT DO NOTHING
            `;
          }
          if (won && boss.free_wheel_daily) {
            const [dailyWin] = await tx<Array<{ count: string | number }>>`
              SELECT COUNT(*) AS count FROM battle_boss_rooms
              WHERE student_id = ${user.id} AND boss_id = ${boss.id}
                AND status = 'completed' AND winner = 'me' AND id <> ${roomId}
                AND finished_at >= (date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei')
            `;
            if (Number(dailyWin?.count ?? 0) === 0) {
              await tx`
                INSERT INTO grid_reward_spin_credits(student_id, available_spins)
                VALUES (${user.id}, 1)
                ON CONFLICT (student_id) DO UPDATE
                SET available_spins = grid_reward_spin_credits.available_spins + 1
              `;
              freeWheelAwarded = true;
            }
          }
          const rewardSummary = {
            game_points: gamePoints,
            system_points: 0,
            shop_points: shopPoints,
            free_wheel_awarded: freeWheelAwarded,
          };
          const [updatedRoom] = await tx<Array<Record<string, unknown>>>`
            UPDATE battle_boss_rooms
            SET status = 'completed',
                student_answers = ${tx.json(answers as never)},
                current_question = 5,
                winner = ${winner},
                reward_summary = ${tx.json(rewardSummary as never)},
                finished_at = CURRENT_TIMESTAMP
            WHERE id = ${roomId}
            RETURNING *
          `;
          return formatBossBattleState(updatedRoom, user.display_name || user.username, lastReveal);
        }

        const [updatedRoom] = await tx<Array<Record<string, unknown>>>`
          UPDATE battle_boss_rooms
          SET student_answers = ${tx.json(answers as never)},
              current_question = ${currQ + 1},
              round_started_at = CURRENT_TIMESTAMP
          WHERE id = ${roomId}
          RETURNING *
        `;
        return formatBossBattleState(updatedRoom, user.display_name || user.username, lastReveal);
      });
      return jsonResponse(state);
    }

    const bossForfeitMatch = apiPath.match(/^\/api\/battles\/boss\/(\d+)\/forfeit$/);
    if (bossForfeitMatch && method === "POST") {
      const user = requireStudent(request);
      const roomId = Number(bossForfeitMatch[1]);
      const db = requireDb();
      await db.begin(async (tx) => {
        await ensureBossBattleTable(tx);
        await tx`
          UPDATE battle_boss_rooms SET status = 'cancelled', finished_at = CURRENT_TIMESTAMP
          WHERE id = ${roomId} AND student_id = ${user.id} AND status = 'active'
        `;
      });
      return jsonResponse({ ok: true });
    }

    if (apiPath === "/api/battles" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ mode?: string }>(request);
      const mode = String(body.mode || "");
      const db = requireDb();
      const state = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        await expireBattleRooms(tx, { studentId: user.id });
        const active = await tx`
          SELECT id FROM battle_rooms WHERE status IN ('waiting', 'active')
            AND (host_id = ${user.id} OR guest_id = ${user.id}) LIMIT 1
        `;
        if (active.length > 0) throw new ApiError(409, "你已有進行中的對戰。");
        const questions = await buildBattleQuestions(tx, mode);
        const [room] = await tx<Array<Record<string, unknown>>>`
          INSERT INTO battle_rooms(mode, host_id, questions)
          VALUES (${mode}, ${user.id}, ${tx.json(questions as never)}) RETURNING *
        `;
        return buildBattleStateResponse(tx, room, user.id);
      });
      return jsonResponse(state);
    }

    const battleJoinMatch = apiPath.match(/^\/api\/battles\/(\d+)\/join$/);
    if (battleJoinMatch && method === "POST") {
      const user = requireStudent(request);
      const roomId = Number(battleJoinMatch[1]);
      const db = requireDb();
      const state = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        await expireBattleRooms(tx, { studentId: user.id });
        const existing = await tx`
          SELECT 1 FROM battle_rooms WHERE status IN ('waiting', 'active')
            AND (host_id = ${user.id} OR guest_id = ${user.id})
        `;
        if (existing.length > 0) throw new ApiError(409, "你已有進行中的對戰。");
        const [room] = await tx<Array<Record<string, unknown>>>`
          UPDATE battle_rooms SET guest_id = ${user.id}, status = 'active',
            round_started_at = CURRENT_TIMESTAMP
          WHERE id = ${roomId} AND status = 'waiting' AND host_id <> ${user.id}
          RETURNING *
        `;
        if (!room) throw new ApiError(409, "房間不存在或已有人加入。");
        return buildBattleStateResponse(tx, room, user.id);
      });
      return jsonResponse(state);
    }

    const battleStateMatch = apiPath.match(/^\/api\/battles\/(\d+)$/);
    if (battleStateMatch && method === "GET") {
      const user = requireStudent(request);
      const roomId = Number(battleStateMatch[1]);
      const db = requireDb();
      const state = await getBattleStateFast(db, roomId, user.id);
      return jsonResponse(state);
    }

    const battleSubmitRunMatch = apiPath.match(/^\/api\/battles\/(\d+)\/submit-run$/);
    if (battleSubmitRunMatch && method === "POST") {
      const user = requireStudent(request);
      const roomId = Number(battleSubmitRunMatch[1]);
      const body = await readJsonBody<{
        answers?: Array<{
          question_index?: number;
          response?: string;
          elapsed_ms?: number;
          pass_card_used?: boolean;
        }>;
      }>(request);
      const rawAnswers = Array.isArray(body.answers) ? body.answers : [];
      if (rawAnswers.length !== 5) {
        throw new ApiError(400, "必須提交完整的 5 題作答紀錄。");
      }
      const db = requireDb();
      const resPayload = await db.begin(async (tx) => {
        await expireBattleRooms(tx, { roomId });
        const [room] = await tx<Array<Record<string, unknown>>>`
          SELECT * FROM battle_rooms WHERE id = ${roomId}
            AND (host_id = ${user.id} OR guest_id = ${user.id}) FOR UPDATE
        `;
        if (!room) throw new ApiError(404, "對戰不存在或已結束。");
        if (room.status === "waiting") {
          throw new ApiError(409, "對手尚未加入對戰。");
        }
        const existingMine = await tx<Array<{ question_index: number }>>`
          SELECT question_index FROM battle_answers
          WHERE room_id = ${roomId} AND student_id = ${user.id}
        `;
        if (room.status === "active" && existingMine.length < 5) {
          const questions = (room.questions as BattleQuestion[]) || [];
          const existingIdx = new Set(existingMine.map((r) => Number(r.question_index)));
          for (let i = 0; i < 5; i++) {
            if (existingIdx.has(i)) continue;
            const item = rawAnswers.find((a) => Number(a.question_index) === i) || rawAnswers[i];
            const q = questions[i];
            const elapsedMs = Math.min(
              BATTLE_ROUND_TIMEOUT_MS,
              Math.max(100, Math.round(Number(item?.elapsed_ms ?? BATTLE_ROUND_TIMEOUT_MS)))
            );
            let usedPass = false;
            if (item?.pass_card_used) {
              const [purchase] = await tx<Array<{ id: number }>>`
                SELECT id FROM shop_purchases WHERE student_id = ${user.id}
                  AND product_key = 'battle_pass' AND status = 'inventory'
                ORDER BY id LIMIT 1 FOR UPDATE
              `;
              if (purchase) {
                await tx`UPDATE shop_purchases SET status = 'used', used_at = CURRENT_TIMESTAMP WHERE id = ${purchase.id}`;
                usedPass = true;
              }
            }
            if (usedPass) {
              await tx`
                INSERT INTO battle_answers(room_id, question_index, student_id, response, is_correct, elapsed_ms, pass_card_used)
                VALUES (${roomId}, ${i}, ${user.id}, 'Pass', FALSE, ${elapsedMs}, TRUE)
                ON CONFLICT DO NOTHING
              `;
            } else {
              const respText = String(item?.response || "").trim();
              const validChoice = q && respText && q.options.includes(respText);
              const isCorrect = Boolean(
                validChoice && respText.toLowerCase() === q.answer.toLowerCase()
              );
              await tx`
                INSERT INTO battle_answers(room_id, question_index, student_id, response, is_correct, elapsed_ms, pass_card_used)
                VALUES (${roomId}, ${i}, ${user.id}, ${validChoice ? respText : ""}, ${isCorrect}, ${elapsedMs}, FALSE)
                ON CONFLICT DO NOTHING
              `;
            }
          }
        }
        return getBattleState(tx, roomId, user.id);
      });
      return jsonResponse(resPayload);
    }

    const battleAnswerMatch = apiPath.match(/^\/api\/battles\/(\d+)\/answer$/);
    if (battleAnswerMatch && method === "POST") {
      const user = requireStudent(request);
      const roomId = Number(battleAnswerMatch[1]);
      const body = await readJsonBody<{
        response?: string;
        question_index?: number;
        client_elapsed_ms?: number;
      }>(request);
      const response = String(body.response || "").trim();
      if (!response || response.length > 500) throw new ApiError(400, "請選擇有效答案。");
      const qIdx = body.question_index !== undefined && body.question_index !== null ? Number(body.question_index) : null;
      if (qIdx !== null && !Number.isInteger(qIdx)) throw new ApiError(400, "對戰題目編號無效。");
      const db = requireDb();
      const resPayload = await db.begin(async (tx) => {
        await expireBattleRooms(tx, { roomId });
        let [room] = await tx<Array<Record<string, unknown>>>`
          SELECT * FROM battle_rooms WHERE id = ${roomId} AND status = 'active'
            AND (host_id = ${user.id} OR guest_id = ${user.id}) FOR UPDATE
        `;
        if (!room) throw new ApiError(404, "對戰不存在或已結束。");
        await advanceBattle(tx, room);
        [room] = await tx<Array<Record<string, unknown>>>`SELECT * FROM battle_rooms WHERE id = ${roomId}`;
        if (room.status !== "active") return getBattleState(tx, roomId, user.id);
        const currQ = Number(room.current_question);
        if (qIdx !== null && qIdx !== currQ) return getBattleState(tx, roomId, user.id);
        const question = (room.questions as BattleQuestion[])[currQ];
        const existing = await tx<Array<{ response: string }>>`
          SELECT response FROM battle_answers WHERE room_id = ${roomId}
            AND question_index = ${currQ} AND student_id = ${user.id}
        `;
        if (existing.length > 0) {
          return getBattleState(tx, roomId, user.id);
        }
        if (!question.options.includes(response)) throw new ApiError(400, "答案不在本題選項內。");
        const elapsed = computeFairElapsedMs(room.round_started_at, body.client_elapsed_ms);
        const isCorrect = response.toLowerCase() === question.answer.toLowerCase();
        await tx`
          INSERT INTO battle_answers(room_id, question_index, student_id, response, is_correct, elapsed_ms)
          VALUES (${roomId}, ${currQ}, ${user.id}, ${response}, ${isCorrect}, ${elapsed})
        `;
        return getBattleState(tx, roomId, user.id);
      });
      return jsonResponse(resPayload);
    }

    const battlePassMatch = apiPath.match(/^\/api\/battles\/(\d+)\/pass$/);
    if (battlePassMatch && method === "POST") {
      const user = requireStudent(request);
      const roomId = Number(battlePassMatch[1]);
      const body = await readJsonBody<{ question_index?: number }>(request).catch(() => ({ question_index: undefined }));
      const qIdx = body.question_index !== undefined && body.question_index !== null ? Number(body.question_index) : null;
      const db = requireDb();
      const resPayload = await db.begin(async (tx) => {
        await expireBattleRooms(tx, { roomId });
        let [room] = await tx<Array<Record<string, unknown>>>`
          SELECT * FROM battle_rooms WHERE id = ${roomId} AND status = 'active'
            AND (host_id = ${user.id} OR guest_id = ${user.id}) FOR UPDATE
        `;
        if (!room) throw new ApiError(404, "對戰不存在或已結束。");
        await advanceBattle(tx, room);
        [room] = await tx<Array<Record<string, unknown>>>`SELECT * FROM battle_rooms WHERE id = ${roomId}`;
        if (room.status !== "active") return getBattleState(tx, roomId, user.id);
        const currQ = Number(room.current_question);
        if (qIdx !== null && qIdx !== currQ) return getBattleState(tx, roomId, user.id);
        const existing = await tx<Array<{ response: string }>>`
          SELECT response FROM battle_answers WHERE room_id = ${roomId}
            AND question_index = ${currQ} AND student_id = ${user.id}
        `;
        if (existing.length > 0) {
          return getBattleState(tx, roomId, user.id);
        }
        const [purchase] = await tx<Array<{ id: number }>>`
          SELECT id FROM shop_purchases WHERE student_id = ${user.id}
            AND product_key = 'battle_pass' AND status = 'inventory'
          ORDER BY id LIMIT 1 FOR UPDATE
        `;
        if (!purchase) throw new ApiError(400, "沒有可使用的 Pass 卡。");
        await tx`
          INSERT INTO battle_answers(room_id, question_index, student_id, response, is_correct, elapsed_ms, pass_card_used)
          VALUES (${roomId}, ${currQ}, ${user.id}, 'Pass', FALSE, 0, TRUE)
        `;
        await tx`UPDATE shop_purchases SET status = 'used', used_at = CURRENT_TIMESTAMP WHERE id = ${purchase.id}`;
        return getBattleState(tx, roomId, user.id);
      });
      return jsonResponse(resPayload);
    }

    const battleCancelMatch = apiPath.match(/^\/api\/battles\/(\d+)\/cancel$/);
    if (battleCancelMatch && method === "POST") {
      const user = requireStudent(request);
      const roomId = Number(battleCancelMatch[1]);
      const db = requireDb();
      await db.begin(async (tx) => {
        await expireBattleRooms(tx, { roomId });
        const res = await tx`
          UPDATE battle_rooms SET status = 'cancelled'
          WHERE id = ${roomId} AND host_id = ${user.id} AND status = 'waiting' RETURNING id
        `;
        if (res.length === 0) throw new ApiError(409, "只能取消自己建立且仍在等待中的房間。");
      });
      return jsonResponse({ ok: true });
    }

    // 25-Grid Claim
    if ((apiPath === "/api/grid/claim" || apiPath === "/api/grid/free-fill") && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<Record<string, unknown>>(request);
      const boardId = Number(body.board_id);
      const cellIndex = Number(body.cell_index);
      const themeId = body.theme_id !== null && body.theme_id !== undefined && body.theme_id !== "" ? Number(body.theme_id) : null;
      const purchaseId = body.purchase_id !== null && body.purchase_id !== undefined ? Number(body.purchase_id) : null;
      const requestId = String(body.request_id || crypto.randomUUID().replace(/-/g, ""));
      if (![1, 2].includes(boardId) || !Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= 25 || requestId.length < 16) {
        throw new ApiError(400, "格盤、格子或請求識別碼無效。");
      }
      const db = requireDb();
      const claimRes = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        await initializeGameWallet(tx, user.id);
        const [prev] = await tx<Array<Record<string, unknown>>>`
          SELECT * FROM grid_wallet_claims WHERE request_id = ${requestId} FOR UPDATE
        `;
        if (prev) {
          if (Number(prev.student_id) !== user.id || Number(prev.board_id) !== boardId || Number(prev.cell_index) !== cellIndex) {
            throw new ApiError(409, "填格識別碼已用於其他操作。");
          }
          return { ok: true, replayed: true, balance: await gameWalletBalance(tx, user.id) };
        }
        let freePurchase = false;
        if (purchaseId !== null) {
          const fp = await tx`
            SELECT id FROM shop_purchases WHERE id = ${purchaseId} AND student_id = ${user.id}
              AND product_key = 'grid_free_fill' AND status = 'inventory' FOR UPDATE
          `;
          if (fp.length === 0) throw new ApiError(404, "找不到免積分填格券。");
          freePurchase = true;
        } else {
          const [used] = await tx<Array<{ count: string | number }>>`
            SELECT COUNT(*) AS count FROM grid_wallet_claims
            WHERE student_id = ${user.id} AND submitted_at >=
              (date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei')
          `;
          if (Number(used?.count ?? 0) >= 3) throw new ApiError(400, "今天已用完 3 次填格機會。");
        }
        const [board] = await tx<Array<{ id: number; round_number: number; completed_lines: number }>>`
          SELECT * FROM grid_boards WHERE id = ${boardId} FOR UPDATE
        `;
        if (!board) throw new ApiError(404, "找不到此格盤。");
        const occ = await tx`SELECT 1 FROM grid_cells WHERE board_id = ${boardId} AND cell_index = ${cellIndex}`;
        if (occ.length > 0) throw new ApiError(409, "此格已有人填入。");
        if (themeId !== null) {
          const ownedTheme = await tx`
            SELECT 1 FROM grid_themes t JOIN shop_purchases p
              ON p.product_key = 'grid_theme_' || t.id AND p.student_id = ${user.id} AND p.status = 'owned'
            WHERE t.id = ${themeId} AND t.is_active = TRUE
          `;
          if (ownedTheme.length === 0) throw new ApiError(403, "尚未擁有此主題。");
        }
        const [profile] = await tx<Array<{ display_name: string; is_anonymous: boolean }>>`
          SELECT display_name, is_anonymous FROM users WHERE id = ${user.id}
        `;
        const rainbowRows = await tx`
          SELECT 1 FROM shop_purchases WHERE student_id = ${user.id}
            AND product_key = 'grid_rainbow' AND status = 'owned'
        `;
        const displayName = profile?.is_anonymous ? "匿名學生" : profile?.display_name || user.display_name;
        const rainbow = rainbowRows.length > 0;
        await tx`
          INSERT INTO grid_cells(board_id, cell_index, student_id, display_name, theme_id, filled_by_rainbow)
          VALUES (${boardId}, ${cellIndex}, ${user.id}, ${displayName}, ${themeId}, ${rainbow})
        `;
        if (freePurchase && purchaseId !== null) {
          await tx`UPDATE shop_purchases SET status = 'used', used_at = CURRENT_TIMESTAMP WHERE id = ${purchaseId}`;
        }
        await tx`
          INSERT INTO grid_board_moves(board_id, round_number, student_id, display_name, cell_index)
          VALUES (${boardId}, ${board.round_number}, ${user.id}, ${displayName}, ${cellIndex})
        `;
        const occupiedRows = await tx<Array<{ cell_index: number }>>`
          SELECT cell_index FROM grid_cells WHERE board_id = ${boardId}
        `;
        const occupiedSet = new Set(occupiedRows.map((r) => Number(r.cell_index)));
        const lines: number[][] = [
          ...Array.from({ length: 5 }, (_, r) => Array.from({ length: 5 }, (_, c) => r * 5 + c)),
          ...Array.from({ length: 5 }, (_, c) => Array.from({ length: 5 }, (_, r) => r * 5 + c)),
          [0, 6, 12, 18, 24],
          [4, 8, 12, 16, 20],
        ];
        const complete = lines.filter((line) => line.every((idx) => occupiedSet.has(idx))).length;
        const newLines = Math.max(0, complete - Number(board.completed_lines));
        let spins = 0;
        let shopPoints = 0;
        for (let ln = Number(board.completed_lines) + 1; ln <= complete; ln++) {
          spins += ln === 1 ? 2 : ln === 2 ? 3 : 5;
          const pts = ln === 1 ? 50 : ln === 2 ? 70 : 100;
          shopPoints += pts;
          await tx`
            INSERT INTO shop_wallet_rewards(student_id, source_key, points)
            VALUES (${user.id}, ${`25grid:${boardId}:${board.round_number}:${ln}`}, ${pts})
            ON CONFLICT DO NOTHING
          `;
        }
        if (spins > 0) {
          await tx`
            INSERT INTO grid_reward_spin_credits(student_id, available_spins)
            VALUES (${user.id}, ${spins})
            ON CONFLICT (student_id) DO UPDATE
            SET available_spins = grid_reward_spin_credits.available_spins + EXCLUDED.available_spins
          `;
        }
        const balance = freePurchase
          ? await gameWalletBalance(tx, user.id)
          : await changeGameWallet(tx, user.id, -5, `grid-claim:${requestId}`, "25宮格填格消費");
        await tx`
          UPDATE grid_boards SET completed_lines = ${complete}, last_move_at = CURRENT_TIMESTAMP
          WHERE id = ${boardId}
        `;
        if (!freePurchase) {
          await tx`
            INSERT INTO grid_wallet_claims(student_id, board_id, cell_index, amount_spent, request_id, completed_lines, reward_spins, shop_points)
            VALUES (${user.id}, ${boardId}, ${cellIndex}, 5, ${requestId}, ${newLines}, ${spins}, ${shopPoints})
          `;
        }
        return {
          ok: true,
          balance,
          completed_lines: newLines,
          reward_spins: spins,
          shop_points: shopPoints,
          free_fill: freePurchase,
        };
      });
      return jsonResponse(claimRes);
    }

    // Word City Color
    if (apiPath === "/api/word-city/color" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ color?: string }>(request);
      const color = String(body.color || "");
      if (!/^#[0-9A-Fa-f]{6}$/.test(color)) throw new ApiError(400, "領地顏色格式無效。");
      const db = requireDb();
      await db`
        INSERT INTO word_city_players(student_id, color) VALUES (${user.id}, ${color.toUpperCase()})
        ON CONFLICT (student_id) DO UPDATE SET color = EXCLUDED.color
      `;
      return jsonResponse({ ok: true });
    }

    // Word City Detector
    if (apiPath === "/api/word-city/detector" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ purchase_id?: number; x?: number; y?: number }>(request);
      const purchaseId = Number(body.purchase_id);
      const x = Number(body.x);
      const y = Number(body.y);
      if (!Number.isInteger(purchaseId) || !Number.isInteger(x) || !Number.isInteger(y) || x < -100 || x > 100 || y < -100 || y > 100) {
        throw new ApiError(400, "探測商品或座標無效。");
      }
      const area: Array<[number, number]> = [[0, 0], [1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
      const db = requireDb();
      const detRes = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        await lockWordCityMap(tx);
        const [settings] = await tx<Array<{ enabled: boolean }>>`SELECT enabled FROM word_city_settings WHERE id = 1`;
        if (!settings?.enabled) throw new ApiError(403, "Word City 目前已暫停。");
        const pend = await tx`SELECT 1 FROM word_city_mine_challenges WHERE student_id = ${user.id} AND status = 'pending'`;
        if (pend.length > 0) throw new ApiError(409, "請先完成目前的地雷挑戰。");
        const pRows = await tx`
          SELECT id FROM shop_purchases WHERE id = ${purchaseId} AND student_id = ${user.id}
            AND product_key = 'word_city_detector' AND status = 'inventory' FOR UPDATE
        `;
        if (pRows.length === 0) throw new ApiError(404, "找不到可使用的地雷探測器。");
        for (const [dx, dy] of area) {
          const px = x + dx;
          const py = y + dy;
          if (px < -100 || px > 100 || py < -100 || py > 100) continue;
          const [tile] = await tx<Array<{ owner_id: number | null; mine_barrier: boolean }>>`
            SELECT owner_id, mine_barrier FROM word_city_tiles WHERE x = ${px} AND y = ${py}
          `;
          if (!tile || (tile.owner_id === null && !tile.mine_barrier)) {
            const checked = await tx`
              INSERT INTO word_city_mine_checks(x, y) VALUES (${px}, ${py}) ON CONFLICT DO NOTHING RETURNING x
            `;
            if (checked.length > 0 && crypto.randomInt(0, 100) < 30) {
              await tx`INSERT INTO word_city_mines(x, y, status) VALUES (${px}, ${py}, 'hidden') ON CONFLICT DO NOTHING`;
            }
          }
        }
        const mineRows = await tx<Array<{ x: number; y: number }>>`
          SELECT x, y FROM word_city_mines
          WHERE status = 'hidden' AND x BETWEEN ${x - 1} AND ${x + 1} AND y BETWEEN ${y - 1} AND ${y + 1}
        `;
        const detected = mineRows.filter((m) => hexDistance(x, y, Number(m.x), Number(m.y)) <= 1).map((m) => [Number(m.x), Number(m.y)]);
        await tx`UPDATE shop_purchases SET status = 'used', used_at = CURRENT_TIMESTAMP WHERE id = ${purchaseId}`;
        return { detected_mines: detected, duration_seconds: 5 };
      });
      return jsonResponse(detRes);
    }

    // Word City Actions
    if (apiPath === "/api/word-city/actions" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<Record<string, unknown>>(request);
      const mode = String(body.mode || "");
      if (!["expand", "bomb", "attack", "teleport"].includes(mode)) {
        throw new ApiError(400, "遊戲操作無效。");
      }
      const requestId = String(body.request_id || "");
      if (requestId.length < 16 || requestId.length > 128) throw new ApiError(400, "操作識別碼無效。");
      const x = mode === "teleport" ? 0 : Number(body.x);
      const y = mode === "teleport" ? 0 : Number(body.y);
      let cost = mode === "expand" || mode === "bomb" ? Number(body.coins ?? 0) : 0;
      const originXInput = mode === "bomb" && body.origin_x !== undefined ? Number(body.origin_x) : null;
      const originYInput = mode === "bomb" && body.origin_y !== undefined ? Number(body.origin_y) : null;
      if (mode !== "teleport") {
        if (!Number.isInteger(x) || !Number.isInteger(y) || x < -100 || x > 100 || y < -100 || y > 100) {
          throw new ApiError(400, "座標超出地圖範圍或無效。");
        }
      }
      if ((mode === "expand" || mode === "bomb") && (!Number.isInteger(cost) || cost < 1)) {
        throw new ApiError(400, "投入積分至少為 1。");
      }

      const db = requireDb();
      const actionRes = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        await lockWordCityMap(tx);
        const [prev] = await tx<Array<Record<string, unknown>>>`
          SELECT student_id, coins_spent, multiplier, payload FROM word_city_actions WHERE request_id = ${requestId}
        `;
        if (prev) {
          if (Number(prev.student_id) !== user.id) throw new ApiError(409, "操作識別碼已使用。");
          return {
            coins_spent: prev.coins_spent,
            multiplier: prev.multiplier,
            ...(prev.payload as Record<string, unknown>),
          };
        }
        const pendingMine = await tx`
          SELECT 1 FROM word_city_mine_challenges WHERE student_id = ${user.id} AND status = 'pending'
        `;
        if (pendingMine.length > 0) throw new ApiError(409, "請先完成目前的地雷挑戰。");
        const [settings] = await tx<Array<Record<string, unknown>>>`
          SELECT enabled, teleport_cost, max_multiplier, max_affected_tiles, bomb_range
          FROM word_city_settings WHERE id = 1
        `;
        if (!settings?.enabled) throw new ApiError(403, "Word City 目前已暫停。");
        await tx`INSERT INTO word_city_players(student_id) VALUES (${user.id}) ON CONFLICT DO NOTHING`;
        await initializeGameWallet(tx, user.id);

        // Auto-spawn 3 random empty tiles if player currently holds 0 tiles
        const currentOwned = await tx<Array<{ x: number; y: number; hp: number }>>`
          SELECT x, y, hp FROM word_city_tiles WHERE owner_id = ${user.id} ORDER BY x, y
        `;
        let respawnedTiles: Array<[number, number]> = [];
        if (currentOwned.length === 0) {
          respawnedTiles = await seedWordCityLand(tx, user.id);
        }

        if (mode === "teleport") {
          cost = Number(settings.teleport_cost);
          if (cost < 1) throw new ApiError(400, "傳送費用設定無效。");
        } else if (mode === "attack") {
          cost = 5;
        }
        const balanceNow = await gameWalletBalance(tx, user.id);
        if (cost > balanceNow) throw new ApiError(400, "遊戲積分不足。");

        let affected = 0;
        let multiplier = 0;
        let damage: number | null = null;
        const minePositions: Array<[number, number]> = [];
        let movedTiles: Array<{ from: [number, number]; to: [number, number] }> = [];
        const formerOwners = new Set<number>();

        if (mode === "teleport") {
          const owned = await tx<Array<{ x: number; y: number; hp: number }>>`
            SELECT x, y, hp FROM word_city_tiles WHERE owner_id = ${user.id} ORDER BY x, y
          `;
          const count = Math.floor(owned.length / 2);
          if (count < 1 || count > Math.max(Number(settings.max_affected_tiles || 20), 20)) {
            throw new ApiError(400, "需至少有 2 格土地，且傳送不可超出影響上限。");
          }
          const occRows = await tx<Array<{ x: number; y: number }>>`SELECT x, y FROM word_city_tiles`;
          const occSet = new Set(occRows.map((r) => `${r.x},${r.y}`));
          const available: Array<[number, number]> = [];
          for (let txCoord = -24; txCoord <= 24; txCoord++) {
            for (let tyCoord = -24; tyCoord <= 24; tyCoord++) {
              if (!occSet.has(`${txCoord},${tyCoord}`)) available.push([txCoord, tyCoord]);
            }
          }
          if (available.length < count) throw new ApiError(409, "合法空地不足，無法傳送。");
          const moved = shuffleArray(owned).slice(0, count);
          const destinations = shuffleArray(available).slice(0, count);
          for (let i = 0; i < count; i++) {
            const m = moved[i];
            const [destX, destY] = destinations[i];
            await tx`DELETE FROM word_city_tiles WHERE x = ${m.x} AND y = ${m.y}`;
            await tx`INSERT INTO word_city_tiles(x, y, owner_id, hp) VALUES (${destX}, ${destY}, ${user.id}, ${m.hp})`;
            movedTiles.push({ from: [Number(m.x), Number(m.y)], to: [destX, destY] });
          }
          affected = count;
        } else if (mode === "attack") {
          const [tile] = await tx<Array<{ owner_id: number | null; hp: number }>>`
            SELECT owner_id, hp FROM word_city_tiles WHERE x = ${x} AND y = ${y} FOR UPDATE
          `;
          if (!tile || Number(tile.owner_id) === user.id) {
            throw new ApiError(400, "請選擇其他玩家或公有土地作為目標。");
          }
          if (tile.owner_id !== null) formerOwners.add(Number(tile.owner_id));
          damage = 2;
          const hp = Number(tile.hp) - damage;
          await tx`
            UPDATE word_city_tiles SET owner_id = ${hp <= 0 ? user.id : tile.owner_id},
              hp = ${hp <= 0 ? 3 : hp} WHERE x = ${x} AND y = ${y}
          `;
          affected = 1;
          multiplier = 1;
        } else {
          // Simplified clear tier rules:
          // expand: 10 coins = 1-ring (radius 1, power 1), 25 coins = 2-ring (radius 2, power 2)
          // bomb: 15 coins = 1-ring (radius 1, power 2), 30 coins = 2-ring (radius 2, power 3)
          let radius = 1;
          let power = 1;
          if (mode === "expand") {
            if (cost === 25) {
              radius = 2;
              power = 2;
            } else if (cost === 10) {
              radius = 1;
              power = 1;
            } else {
              radius = Math.max(1, Math.min(Number(settings.max_multiplier || 6), Math.floor((cost + 14) / 15)));
              power = radius;
            }
          } else {
            if (cost === 30) {
              radius = 2;
              power = 3;
            } else if (cost === 15) {
              radius = 1;
              power = 2;
            } else {
              radius = Math.max(1, Math.min(Number(settings.max_multiplier || 6), Math.floor((cost + 14) / 15)));
              power = radius + 1;
            }
          }
          multiplier = radius;
          if (multiplier > Number(settings.max_multiplier || 6)) {
            throw new ApiError(400, "本次操作範圍超過遊戲設定上限。");
          }
          if (mode === "expand") {
            const center = await tx`
              SELECT 1 FROM word_city_tiles WHERE x = ${x} AND y = ${y} AND owner_id = ${user.id}
            `;
            if (center.length === 0) throw new ApiError(400, "擴張中心必須是自己的土地。");
          } else {
            const ownedList = await tx<Array<{ x: number; y: number }>>`
              SELECT x, y FROM word_city_tiles WHERE owner_id = ${user.id}
            `;
            if (ownedList.length === 0) throw new ApiError(400, "找不到可用於發射爆彈的領地。");
            let bestOrigin = ownedList[0];
            if (
              originXInput !== null &&
              originYInput !== null &&
              Number.isInteger(originXInput) &&
              Number.isInteger(originYInput) &&
              ownedList.some((t) => Number(t.x) === originXInput && Number(t.y) === originYInput)
            ) {
              bestOrigin = { x: originXInput, y: originYInput };
            } else {
              let bestDist = hexDistance(x, y, bestOrigin.x, bestOrigin.y);
              for (const ot of ownedList) {
                const d = hexDistance(x, y, ot.x, ot.y);
                if (d < bestDist) {
                  bestDist = d;
                  bestOrigin = ot;
                }
              }
            }
            const effectiveRange = Math.max(Number(settings.bomb_range || 4), 8);
            if (hexDistance(x, y, bestOrigin.x, bestOrigin.y) > effectiveRange) {
              throw new ApiError(400, `爆彈目標超出最大射程 ${effectiveRange} 格。`);
            }
          }

          const targets: Array<[number, number]> = [];
          for (let txCoord = x - radius; txCoord <= x + radius; txCoord++) {
            for (let tyCoord = y - radius; tyCoord <= y + radius; tyCoord++) {
              if (txCoord < -100 || txCoord > 100 || tyCoord < -100 || tyCoord > 100) continue;
              if (hexDistance(txCoord, tyCoord, x, y) > radius) continue;
              if (mode === "expand" && txCoord === x && tyCoord === y) continue;
              targets.push([txCoord, tyCoord]);
            }
          }
          if (targets.length > Math.max(Number(settings.max_affected_tiles || 20), 20)) {
            throw new ApiError(400, "本次影響土地超過遊戲設定上限。");
          }
          for (const [txCoord, tyCoord] of targets) {
            const [tile] = await tx<Array<{ owner_id: number | null; hp: number; mine_barrier: boolean }>>`
              SELECT owner_id, hp, mine_barrier FROM word_city_tiles
              WHERE x = ${txCoord} AND y = ${tyCoord} FOR UPDATE
            `;
            if (mode === "expand") {
              if (!tile || (tile.owner_id === null && !tile.mine_barrier)) {
                const checked = await tx`
                  INSERT INTO word_city_mine_checks(x, y) VALUES (${txCoord}, ${tyCoord})
                  ON CONFLICT DO NOTHING RETURNING x
                `;
                if (checked.length > 0 && crypto.randomInt(0, 100) < 30) {
                  await tx`
                    INSERT INTO word_city_mines(x, y, status) VALUES (${txCoord}, ${tyCoord}, 'hidden')
                    ON CONFLICT DO NOTHING
                  `;
                }
                const mine = await tx`
                  SELECT 1 FROM word_city_mines WHERE x = ${txCoord} AND y = ${tyCoord} AND status = 'hidden'
                `;
                if (mine.length > 0) minePositions.push([txCoord, tyCoord]);
                if (!tile) {
                  await tx`INSERT INTO word_city_tiles(x, y, owner_id, hp) VALUES (${txCoord}, ${tyCoord}, ${user.id}, 3)`;
                } else {
                  await tx`UPDATE word_city_tiles SET owner_id = ${user.id}, hp = 3 WHERE x = ${txCoord} AND y = ${tyCoord}`;
                }
                affected += 1;
              } else if (Number(tile.owner_id) !== user.id) {
                const hp = Number(tile.hp) - power;
                if (hp <= 0 && tile.owner_id !== null) formerOwners.add(Number(tile.owner_id));
                await tx`
                  UPDATE word_city_tiles SET owner_id = ${hp <= 0 ? user.id : tile.owner_id},
                    hp = ${hp <= 0 ? 3 : hp},
                    mine_barrier = ${hp <= 0 ? false : tile.mine_barrier}
                  WHERE x = ${txCoord} AND y = ${tyCoord}
                `;
                affected += 1;
              }
            } else if (tile) {
              if (Number(tile.owner_id) === user.id) {
                await tx`
                  UPDATE word_city_tiles SET hp = hp + ${power} WHERE x = ${txCoord} AND y = ${tyCoord}
                `;
              } else {
                const hp = Number(tile.hp) - power;
                if (hp <= 0 && tile.owner_id !== null) formerOwners.add(Number(tile.owner_id));
                await tx`
                  UPDATE word_city_tiles SET owner_id = ${hp <= 0 ? user.id : tile.owner_id},
                    hp = ${hp <= 0 ? 3 : hp},
                    mine_barrier = ${hp <= 0 ? false : tile.mine_barrier}
                  WHERE x = ${txCoord} AND y = ${tyCoord}
                `;
              }
              affected += 1;
            }
          }
        }

        let challengeIds: number[] = [];
        if (minePositions.length > 0) {
          const qs = await tx<Array<{ id: number; prompt: string; options: string[]; answer: string }>>`
            SELECT q.id, q.prompt, q.options, q.answer FROM questions q
            LEFT JOIN question_banks b ON b.id = q.bank_id
            LEFT JOIN question_bank_scopes scope ON scope.bank_id = q.bank_id AND scope.name = BTRIM(q.scope)
            WHERE q.is_published = TRUE AND q.question_type = 'choice'
              AND q.created_for_assignment_id IS NULL
              AND (q.bank_id IS NULL OR (b.is_active = TRUE AND b.deleted_at IS NULL))
              AND (scope.id IS NULL OR (scope.is_active = TRUE AND scope.deleted_at IS NULL))
            ORDER BY RANDOM() LIMIT 3
          `;
          if (qs.length < 3) throw new ApiError(409, "地雷挑戰需要至少 3 題已發布的選擇題。");
          const [ch] = await tx<Array<{ id: number }>>`
            INSERT INTO word_city_mine_challenges(student_id, mine_positions, questions, request_id)
            VALUES (${user.id}, ${tx.json(minePositions as never)}, ${tx.json(qs as never)}, ${`mine:${requestId}`})
            RETURNING id
          `;
          challengeIds = [ch.id];
          for (const [mx, my] of minePositions) {
            await tx`UPDATE word_city_mines SET status = 'pending' WHERE x = ${mx} AND y = ${my}`;
          }
        }

        await restoreEliminatedWordCityPlayers(tx, formerOwners);
        const newBal = await changeGameWallet(tx, user.id, -cost, `word-city:${requestId}`, `Word City ${mode} 消費`);
        await tx`UPDATE word_city_players SET spent_coins = spent_coins + ${cost} WHERE student_id = ${user.id}`;
        const resultObj: Record<string, unknown> = {
          affected,
          damage,
          mine_challenges: challengeIds,
          ...(respawnedTiles.length ? { respawned_tiles: respawnedTiles } : {}),
          ...(movedTiles.length ? { moved: movedTiles } : {}),
        };
        await tx`
          INSERT INTO word_city_actions(student_id, action_type, coins_spent, multiplier, payload, request_id)
          VALUES (${user.id}, ${mode}, ${cost}, ${multiplier}, ${tx.json(resultObj as never)}, ${requestId})
        `;
        return { ok: true, ...resultObj, coins_spent: cost, multiplier, balance: newBal };
      });
      return jsonResponse(actionRes);
    }

    // Word City Mine Challenge Submit
    const mineMatch = apiPath.match(/^\/api\/word-city\/challenges\/(\d+)$/);
    if (mineMatch && method === "POST") {
      const user = requireStudent(request);
      const challengeId = Number(mineMatch[1]);
      const body = await readJsonBody<{ responses?: Record<string, string> }>(request);
      if (!body.responses || typeof body.responses !== "object") {
        throw new ApiError(400, "地雷挑戰作答格式無效。");
      }
      const responses = body.responses;
      const db = requireDb();
      const chRes = await db.begin(async (tx) => {
        await lockWordCityMap(tx);
        const [ch] = await tx<Array<{
          status: string;
          correct_count: number | null;
          mine_positions: Array<[number, number]>;
          questions: Array<{ id: number; answer: string }>;
        }>>`
          SELECT * FROM word_city_mine_challenges
          WHERE id = ${challengeId} AND student_id = ${user.id} FOR UPDATE
        `;
        if (!ch) throw new ApiError(404, "找不到地雷挑戰。");
        if (ch.status !== "pending") return { status: ch.status, correct_count: ch.correct_count };
        for (const q of ch.questions) {
          if (!(String(q.id) in responses)) throw new ApiError(400, "請完成三題地雷挑戰。");
        }
        const correctCount = ch.questions.filter(
          (q) => String(responses[String(q.id)] || "").trim().toLowerCase() === String(q.answer || "").trim().toLowerCase()
        ).length;
        let status = "cleared";
        let bonusCoins = 0;
        let newBalance: number | undefined;
        if (correctCount === 3) {
          for (const [x, y] of ch.mine_positions) {
            await tx`UPDATE word_city_mines SET status = 'cleared' WHERE x = ${x} AND y = ${y}`;
          }
          bonusCoins = 15;
          newBalance = await changeGameWallet(
            tx,
            user.id,
            bonusCoins,
            `mine_defuse:${challengeId}`,
            "成功拆除地雷獎勵"
          );
        } else {
          status = "exploded";
          const ring: Array<[number, number]> = [[0, 0], [1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
          const formerOwners = new Set<number>();
          for (const [x, y] of ch.mine_positions) {
            for (const [dx, dy] of ring) {
              const px = x + dx;
              const py = y + dy;
              if (px < -100 || px > 100 || py < -100 || py > 100) continue;
              const [existing] = await tx<Array<{ owner_id: number | null }>>`
                SELECT owner_id FROM word_city_tiles WHERE x = ${px} AND y = ${py}
              `;
              if (existing && existing.owner_id !== null) formerOwners.add(Number(existing.owner_id));
              await tx`
                INSERT INTO word_city_tiles(x, y, owner_id, hp, mine_barrier)
                VALUES (${px}, ${py}, NULL, 10, TRUE)
                ON CONFLICT (x, y) DO UPDATE SET owner_id = NULL, hp = 10, mine_barrier = TRUE
              `;
            }
            await tx`UPDATE word_city_mines SET status = 'barrier' WHERE x = ${x} AND y = ${y}`;
          }
          await restoreEliminatedWordCityPlayers(tx, formerOwners);
        }
        await tx`
          UPDATE word_city_mine_challenges SET status = 'completed', correct_count = ${correctCount}
          WHERE id = ${challengeId}
        `;
        return {
          status,
          correct_count: correctCount,
          bonus_coins: bonusCoins,
          ...(newBalance !== undefined ? { balance: newBalance } : {}),
        };
      });
      return jsonResponse(chRes);
    }

    return jsonResponse({ detail: `找不到 API 路徑：${apiPath}` }, 404);
  } catch (err) {
    if (err instanceof ApiError) {
      return jsonResponse({ detail: err.message }, err.status);
    }
    console.error("CCSS_Game API error:", err);
    return jsonResponse({ detail: "遊戲伺服器暫時發生錯誤，請稍後再試。" }, 500);
  }
}

export async function GET(request: Request): Promise<Response> {
  return handleApiRequest(request);
}
export async function POST(request: Request): Promise<Response> {
  return handleApiRequest(request);
}
export async function PUT(request: Request): Promise<Response> {
  return handleApiRequest(request);
}
export async function PATCH(request: Request): Promise<Response> {
  return handleApiRequest(request);
}
export async function DELETE(request: Request): Promise<Response> {
  return handleApiRequest(request);
}
