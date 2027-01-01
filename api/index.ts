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
): Promise<{
  battle: number;
  grid_and_boss: number;
  streak: number;
  world_boss_badge: number;
  world_boss_normal: number;
  total: number;
}> {
  await ensureWorldBossAndPrefsTables(tx);
  const [counts] = await tx<
    Array<{
      battle_cnt: string | number;
      streak_cnt: string | number;
      grid_cnt: string | number;
      wb_badge_cnt: string | number;
      wb_normal_cnt: string | number;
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
      COALESCE((SELECT available_spins FROM grid_reward_spin_credits WHERE student_id = ${studentId}), 0) AS grid_cnt,
      COALESCE((SELECT badge_spins FROM world_boss_spin_credits WHERE student_id = ${studentId}), 0) AS wb_badge_cnt,
      COALESCE((SELECT normal_spins FROM world_boss_spin_credits WHERE student_id = ${studentId}), 0) AS wb_normal_cnt
  `;
  const battle = Number(counts?.battle_cnt ?? 0);
  const streak = Number(counts?.streak_cnt ?? 0);
  const grid_and_boss = Number(counts?.grid_cnt ?? 0);
  const world_boss_badge = Number(counts?.wb_badge_cnt ?? 0);
  const world_boss_normal = Number(counts?.wb_normal_cnt ?? 0);
  return {
    battle,
    grid_and_boss,
    streak,
    world_boss_badge,
    world_boss_normal,
    total: battle + grid_and_boss + streak + world_boss_badge + world_boss_normal,
  };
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

function normalizeReorderSentence(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function scrambleReorderTokens(options: unknown, answer = ""): string[] {
  const raw = Array.isArray(options)
    ? options.map((item) => String(item ?? "").trim()).filter(Boolean)
    : [];
  const tokens =
    raw.length >= 2 ? raw : normalizeReorderSentence(answer).split(" ").filter(Boolean);
  if (tokens.length < 2) return tokens;
  const scrambled = shuffleArray(tokens);
  const targetNorm = normalizeReorderSentence(answer || tokens.join(" ")).toLowerCase();
  if (normalizeReorderSentence(scrambled.join(" ")).toLowerCase() === targetNorm) {
    return [...scrambled.slice(1), scrambled[0]];
  }
  return scrambled;
}

function isBattleOrMineResponseCorrect(
  questionType: string | undefined,
  response: unknown,
  answer: unknown
): boolean {
  if (questionType === "sentence_reorder") {
    const normResp = normalizeReorderSentence(response).toLowerCase();
    const normAns = normalizeReorderSentence(answer).toLowerCase();
    return Boolean(normResp) && normResp === normAns;
  }
  const resp = String(response ?? "").trim().toLowerCase();
  const ans = String(answer ?? "").trim().toLowerCase();
  return Boolean(resp) && resp === ans;
}

async function ensureReorderTable(tx: TxSql): Promise<void> {
  const [exists] = await tx<Array<{ ok: boolean }>>`
    SELECT (to_regclass('public.sentence_reorder_attempts') IS NOT NULL) AS ok
  `;
  if (exists?.ok) return;
  await tx`
    CREATE TABLE IF NOT EXISTS sentence_reorder_attempts (
      student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
      response TEXT NOT NULL DEFAULT '',
      is_correct BOOLEAN NOT NULL DEFAULT FALSE,
      coins_awarded INTEGER NOT NULL DEFAULT 0,
      shop_points_awarded INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (student_id, question_id)
    )
  `;
}

const BATTLE_ROUND_TIMEOUT_MS = 15000;
const BATTLE_REVEAL_MS = 2400;
const BATTLE_ASYNC_MATCH_MAX_MS = 90000;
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

async function ensureBossBattleTable(tx: TxSql): Promise<void> {
  const [exists] = await tx<Array<{ ok: boolean }>>`
    SELECT (to_regclass('public.battle_boss_rooms') IS NOT NULL) AS ok
  `;
  if (exists?.ok) return;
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
}

function buildBossPlan(questions: BattleQuestion[], boss: BossProfileSpec): BossPlanEntry[] {
  return questions.map((q) => {
    const roll = crypto.randomInt(0, 1000) / 1000;
    const isCorrect = roll < boss.accuracy;
    let response = q.answer;
    if (!isCorrect) {
      if (q.question_type === "sentence_reorder") {
        response = scrambleReorderTokens(q.options, q.answer).join(" ");
      } else {
        const wrongs = q.options.filter((opt) => opt.toLowerCase() !== q.answer.toLowerCase());
        response = wrongs.length > 0 ? wrongs[crypto.randomInt(0, wrongs.length)] : q.options[0];
      }
    }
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
          question_type: activeQ.question_type || "choice",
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
  id?: number | null;
  question_type?: "choice" | "sentence_reorder";
  prompt: string;
  options: string[];
  answer: string;
  explanation?: string;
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
        id: null,
        question_type: "choice",
        prompt: mode === "en_to_zh" ? row.word : row.meaning,
        options,
        answer,
        explanation: `${row.word} — ${row.meaning}`,
        category: mode === "en_to_zh" ? "單字英譯中" : "單字中譯英",
        difficulty: "基礎",
      };
    });
  }
  if (mode !== "question_bank") {
    throw new ApiError(400, "對戰模式無效。");
  }
  const rows = await tx<
    Array<{
      id: number;
      category: string;
      difficulty: string;
      question_type: string;
      prompt: string;
      options: string[];
      answer: string;
      explanation: string;
    }>
  >`
    SELECT q.id, q.category, q.difficulty, q.question_type, q.prompt, q.options, q.answer,
           COALESCE(q.explanation, '') AS explanation
    FROM questions q
    LEFT JOIN question_banks b ON b.id = q.bank_id
    LEFT JOIN question_bank_scopes scope ON scope.bank_id = q.bank_id
         AND scope.name = BTRIM(q.scope)
    WHERE q.is_published = TRUE AND q.question_type IN ('choice', 'sentence_reorder')
      AND q.created_for_assignment_id IS NULL
      AND (q.bank_id IS NULL OR (b.is_active = TRUE AND b.deleted_at IS NULL))
      AND (scope.id IS NULL OR (scope.is_active = TRUE AND scope.deleted_at IS NULL))
    ORDER BY RANDOM() LIMIT 30
  `;
  const questions: BattleQuestion[] = [];
  for (const row of rows) {
    if (row.question_type === "sentence_reorder") {
      const scrambled = scrambleReorderTokens(row.options, row.answer);
      const normAns = normalizeReorderSentence(row.answer);
      if (scrambled.length >= 2 && normAns) {
        questions.push({
          id: Number(row.id),
          question_type: "sentence_reorder",
          prompt: row.prompt,
          options: scrambled,
          answer: normAns,
          explanation: row.explanation || "",
          category: row.category,
          difficulty: row.difficulty,
        });
      }
    } else if (Array.isArray(row.options) && row.options.length >= 2 && row.options.includes(row.answer)) {
      questions.push({
        id: Number(row.id),
        question_type: "choice",
        prompt: row.prompt,
        options: row.options,
        answer: row.answer,
        explanation: row.explanation || "",
        category: row.category,
        difficulty: row.difficulty,
      });
    }
    if (questions.length === 5) break;
  }
  if (questions.length < 5) {
    throw new ApiError(400, "題庫對戰至少需要 5 題有效的已發布選擇題或句子重組題。");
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
    const playerAnswers = answers.filter((a) => Number(a.student_id) === playerId);
    const avgMs = playerAnswers.length
      ? playerAnswers.reduce((sum, a) => sum + Number(a.elapsed_ms || 0), 0) / playerAnswers.length
      : BATTLE_ROUND_TIMEOUT_MS;
    const correctCount = playerAnswers.filter((a) => a.is_correct).length;
    const speedBonus = won && avgMs <= 5000 ? 25 : won && avgMs <= 8000 ? 15 : 0;
    const perfectBonus = correctCount === 5 ? 20 : correctCount >= 4 ? 10 : 0;
    const comebackBonus = !won && wins[playerId] === 0 && wins[winner ?? -1] >= 3 ? 15 : 0;
    const points = Math.floor(((won ? 100 : 50) + speedBonus + perfectBonus + comebackBonus) * multiplier + 0.5);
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
          question_type: q.question_type || "choice",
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

const WORD_CITY_ATTACK_RANGE = 4;

async function lockWordCityMap(tx: TxSql): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(1128485715)`;
}

async function ensureGridClaimsAllowFreeFills(tx: TxSql): Promise<void> {
  const [constraint] = await tx<Array<{ definition: string }>>`
    SELECT pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE conrelid = 'public.grid_wallet_claims'::regclass
      AND conname = 'grid_wallet_claims_amount_spent_check'
  `;
  if (constraint?.definition && /amount_spent\s*>=\s*0/i.test(constraint.definition)) return;

  await tx`SELECT pg_advisory_xact_lock(1128485716)`;
  const [latestConstraint] = await tx<Array<{ definition: string }>>`
    SELECT pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE conrelid = 'public.grid_wallet_claims'::regclass
      AND conname = 'grid_wallet_claims_amount_spent_check'
  `;
  if (latestConstraint?.definition && /amount_spent\s*>=\s*0/i.test(latestConstraint.definition)) return;

  await tx`ALTER TABLE public.grid_wallet_claims
    DROP CONSTRAINT IF EXISTS grid_wallet_claims_amount_spent_check`;
  await tx`ALTER TABLE public.grid_wallet_claims
    ADD CONSTRAINT grid_wallet_claims_amount_spent_check CHECK (amount_spent >= 0)`;
}

async function seedWordCityLand(tx: TxSql, studentId: number): Promise<Array<[number, number]>> {
  await lockWordCityMap(tx);
  const existingLand = await tx`
    SELECT 1 FROM word_city_tiles WHERE owner_id = ${studentId} LIMIT 1
  `;
  if (existingLand.length > 0) return [];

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
    await ensureWorldBossAndPrefsTables(tx);
    await ensureGameWrongQuestionsTable(tx);
    await ensureReorderTable(tx);
    await ensureGameShopCatalog(tx);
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
    const questionBanks = await fetchAvailableQuestionBanks(tx);
    const studentPrefs = await getStudentQuestionPrefs(tx, user.id);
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

    const shopProducts = await listGameShopProducts(tx);
    const worldBossSummary = await getWorldBossSummary(tx);
    const [wrongCountRow] = await tx<Array<{ count: string | number }>>`
      SELECT COUNT(*) AS count FROM game_wrong_questions
      WHERE student_id = ${user.id} AND reviewed_correct = FALSE
    `;
    const [dailyReorderRow] = await tx<Array<{ count: string | number }>>`
      SELECT COUNT(*) AS count FROM sentence_reorder_attempts
      WHERE student_id = ${user.id}
        AND is_correct = TRUE
        AND created_at >= (date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei')
    `;
    const [dailyBossRow] = await tx<Array<{ count: string | number }>>`
      SELECT COUNT(*) AS count FROM battle_boss_rooms
      WHERE student_id = ${user.id}
        AND status = 'completed'
        AND finished_at >= (date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei')
    `;
    const dailyQuestionCount = Number(dailyReorderRow?.count ?? 0) + Number(dailyBossRow?.count ?? 0) * 5;
    const [streakRow] = await tx<Array<{ streak: string | number }>>`
      SELECT COALESCE(MAX(streak_day), 0) AS streak
      FROM daily_login_rewards
      WHERE student_id = ${user.id}
    `;
    const learningStreak = Number(streakRow?.streak ?? 0);
    const rewardMapStep = learningStreak > 0 ? ((learningStreak - 1) % 7) + 1 : 1;
    const rewardMapDate = getTaipeiWorldBossWindow().bossDate;
    const rewardMapRows = await tx<Array<{ source_key: string }>>`
      SELECT source_key FROM shop_wallet_rewards
      WHERE student_id = ${user.id}
        AND source_key LIKE ${`reward_map:${rewardMapDate}:day:%`}
    `;
    const rewardMapClaimed = rewardMapRows
      .map((row) => Number(String(row.source_key).split(":").pop() || 0))
      .filter((day) => day >= 1 && day <= 7);
    const [chestRow] = await tx<Array<{ id: number }>>`
      SELECT id FROM shop_wallet_rewards
      WHERE student_id = ${user.id} AND source_key LIKE 'daily_chest:%'
        AND source_key = ${`daily_chest:${getTaipeiWorldBossWindow().bossDate}`}
      LIMIT 1
    `;
    const [reorderCountRow] = await tx<Array<{ count: string | number }>>`
      SELECT COUNT(*) AS count FROM sentence_reorder_attempts
      WHERE student_id = ${user.id} AND is_correct = TRUE
    `;
    const [bossWinRow] = await tx<Array<{ count: string | number }>>`
      SELECT COUNT(*) AS count FROM battle_boss_rooms
      WHERE student_id = ${user.id} AND status = 'completed' AND winner = 'me'
    `;
    const [badgeCountRow] = await tx<Array<{ count: string | number }>>`
      SELECT COUNT(*) AS count FROM student_badges
      WHERE student_id = ${user.id} AND badge_type = 'animal'
    `;
    const [ownedCityRow] = await tx<Array<{ count: string | number }>>`
      SELECT COUNT(*) AS count FROM word_city_tiles
      WHERE owner_id = ${user.id}
    `;
    const reorderCount = Number(reorderCountRow?.count ?? 0);
    const bossWins = Number(bossWinRow?.count ?? 0);
    const badgeCount = Number(badgeCountRow?.count ?? 0);
    const ownedCityCount = Number(ownedCityRow?.count ?? 0);
    const achievements = [
      { id: "sentence-10", name: "句型新手", icon: "🧩", progress: reorderCount, target: 10, unlocked: reorderCount >= 10 },
      { id: "boss-5", name: "魔王獵人", icon: "⚔️", progress: bossWins, target: 5, unlocked: bossWins >= 5 },
      { id: "badge-10", name: "台灣徽章蒐集家", icon: "🐾", progress: badgeCount, target: 10, unlocked: badgeCount >= 10 },
      { id: "city-15", name: "城市拓荒者", icon: "🏙️", progress: ownedCityCount, target: 15, unlocked: ownedCityCount >= 15 },
    ];
    const leaderboardRows = await tx<Array<{ student_id: number; display_name: string; score: string | number }>>`
      SELECT bs.student_id, u.display_name,
             bs.score + COALESCE((SELECT SUM(system_points) FROM battle_rewards br WHERE br.student_id = bs.student_id), 0) AS score
      FROM battle_scores bs
      JOIN users u ON u.id = bs.student_id
      ORDER BY score DESC
      LIMIT 8
    `;
    const leaderboard = leaderboardRows.map((row, index) => ({
      student_id: Number(row.student_id),
      display_name: row.display_name,
      score: Number(row.score ?? 0),
      rank: index + 1,
    }));

    return {
      wallet_balance: wallet,
      system_score: score,
      shop_balance: shopBal,
      wrong_questions_count: Number(wrongCountRow?.count ?? 0),
      daily_question_count: dailyQuestionCount,
      learning_streak: learningStreak,
      daily_chest_claimed: Boolean(chestRow),
      reward_map_step: rewardMapStep,
      reward_map_claimed: rewardMapClaimed,
      achievements,
      leaderboard,
      free_wheel_count: wheelBd.total,
      free_wheel_breakdown: {
        battle: wheelBd.battle,
        grid_and_boss: wheelBd.grid_and_boss,
        streak: wheelBd.streak,
        world_boss_badge: wheelBd.world_boss_badge,
        world_boss_normal: wheelBd.world_boss_normal,
      },
      question_banks: questionBanks,
      mine_question_pref: {
        bank_id: studentPrefs.mine_bank_id,
        scope: studentPrefs.mine_scope,
      },
      raid_question_pref: {
        bank_id: studentPrefs.raid_bank_id,
        scope: studentPrefs.raid_scope,
      },
      owned_animal_badges: ownedBadgeRows.map((b) => b.badge_key),
      recent_spins: recentSpins,
      battles,
      open_battles: openRooms,
      bosses: BOSS_PROFILES,
      active_boss_battle: activeBossBattle,
      themes,
      purchases,
      shop_products: shopProducts,
      world_boss_summary: worldBossSummary,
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
   Game-Only Shop Catalog & Helpers (Syncs with CCSS shop_purchases)
   ===================================================================== */
interface GameShopCatalogEntry {
  product_key: string;
  name: string;
  price: number;
  duration_label: string;
  category: "world_boss" | "battle" | "grid" | "city" | "wheel" | "collection";
  icon: string;
  repeatable: boolean;
}

const GAME_SHOP_CATALOG: GameShopCatalogEntry[] = [
  {
    product_key: "world_boss_revive",
    name: "暗夜魔王免死金牌",
    price: 120,
    duration_label: "免疫一次扣命；若生命歸零可立即復活 5 條命",
    category: "world_boss",
    icon: "🛡️",
    repeatable: true,
  },
  {
    product_key: "world_boss_max_dmg",
    name: "暗夜魔王最大傷害強化",
    price: 180,
    duration_label: "下一次命中暗夜魔王必造成滿額 50 HP 傷害",
    category: "world_boss",
    icon: "⚡",
    repeatable: true,
  },
  {
    product_key: "world_boss_summon",
    name: "暗夜魔王無限時召喚卷",
    price: 400,
    duration_label: "不限時段發起 1 分鐘倒數召喚並開放全體討伐 1 小時",
    category: "world_boss",
    icon: "🕯️",
    repeatable: true,
  },
  {
    product_key: "battle_pass",
    name: "對戰題目 Pass 卡",
    price: 200,
    duration_label: "在一題對戰中跳過作答",
    category: "battle",
    icon: "⏭️",
    repeatable: true,
  },
  {
    product_key: "grid_free_fill",
    name: "25宮格免積分填格券",
    price: 100,
    duration_label: "免扣遊戲積分直接選一格加入共用25宮格",
    category: "grid",
    icon: "🎫",
    repeatable: true,
  },
  {
    product_key: "grid_rainbow",
    name: "25宮格彩色動畫",
    price: 300,
    duration_label: "永久解鎖個人填入格子的彩色動畫",
    category: "grid",
    icon: "🌈",
    repeatable: false,
  },
  {
    product_key: "word_city_detector",
    name: "領土地雷探測器",
    price: 100,
    duration_label: "探測選定土地周圍的地雷位置",
    category: "city",
    icon: "📡",
    repeatable: true,
  },
  {
    product_key: "wheel_spin",
    name: "轉盤次數",
    price: 30,
    duration_label: "購買後可使用一次",
    category: "wheel",
    icon: "🎡",
    repeatable: true,
  },
  {
    product_key: "collection_boss_dragon_frame",
    name: "收藏・幻影龍頭像框",
    price: 280,
    duration_label: "永久解鎖限定頭像框，展示你的魔王收藏成就",
    category: "collection",
    icon: "🐉",
    repeatable: false,
  },
  {
    product_key: "collection_word_city_map",
    name: "收藏・六角城市古地圖",
    price: 220,
    duration_label: "永久收藏品；解鎖 Word City 專屬古地圖裝飾",
    category: "collection",
    icon: "🗺️",
    repeatable: false,
  },
  {
    product_key: "collection_answer_spark",
    name: "收藏・知識星火徽章",
    price: 160,
    duration_label: "永久收藏品；可在個人頁與遊戲頭像周圍展示光效",
    category: "collection",
    icon: "✨",
    repeatable: false,
  },
  {
    product_key: "city_repair_charge",
    name: "Word City 領地修復劑",
    price: 90,
    duration_label: "進入背包後可使用於選定己方領地，立即恢復 3 HP",
    category: "city",
    icon: "🧪",
    repeatable: true,
  },
  {
    product_key: "battle_retry",
    name: "對戰重來券",
    price: 140,
    duration_label: "實戰道具；可在一次 Boss 失敗結算後重玩而不扣生命排名",
    category: "battle",
    icon: "🔄",
    repeatable: true,
  },
  {
    product_key: "boss_combo_charge",
    name: "魔王連擊充能晶",
    price: 150,
    duration_label: "進入背包後可使用；下一次答對魔王攻擊題額外累積 2 點暴走能量",
    category: "world_boss",
    icon: "💎",
    repeatable: true,
  },
  {
    product_key: "battle_focus_hour",
    name: "對戰專注時光卡",
    price: 220,
    duration_label: "單場對戰答題獎勵額外 +25%；可與每日活動效果疊加",
    category: "battle",
    icon: "🎯",
    repeatable: true,
  },
  {
    product_key: "battle_second_chance",
    name: "真人對戰第二次機會",
    price: 180,
    duration_label: "單場失敗後保留一次重試機會，不浪費成長連勝紀錄",
    category: "battle",
    icon: "↩️",
    repeatable: true,
  },
  {
    product_key: "battle_speed_boost",
    name: "極速答題加速卡",
    price: 90,
    duration_label: "一次對戰中每題計時容錯 +2 秒，幫助穩定連擊",
    category: "battle",
    icon: "⏱️",
    repeatable: true,
  },
  {
    product_key: "grid_wide_preview",
    name: "宮格全域預覽眼",
    price: 140,
    duration_label: "永久解鎖連線與空格的完整預覽提示，規劃連線更直觀",
    category: "grid",
    icon: "👁️",
    repeatable: false,
  },
  {
    product_key: "grid_guard_line",
    name: "宮格防守補位石",
    price: 110,
    duration_label: "一次填格後自動標記最強防守位，降低被其他學生搶線",
    category: "grid",
    icon: "🧱",
    repeatable: true,
  },
  {
    product_key: "city_quick_expand",
    name: "領地快速擴張券",
    price: 250,
    duration_label: "單次擴張時消除部分費用並保留完整預覽範圍",
    category: "city",
    icon: "🚀",
    repeatable: true,
  },
  {
    product_key: "city_shield_tile",
    name: "單格領地守護盾",
    price: 160,
    duration_label: "保護選定己方領地在下一次敵方攻擊中免除 1 HP 損失",
    category: "city",
    icon: "🏰",
    repeatable: true,
  },
  {
    product_key: "wheel_double_luck",
    name: "幸運加倍符",
    price: 200,
    duration_label: "下一次轉盤獎勵提高一級；若抽中徽章則保證可獲得積分",
    category: "wheel",
    icon: "🍀",
    repeatable: true,
  },
  {
    product_key: "wheel_badge_magnet",
    name: "徽章收藏磁鐵",
    price: 330,
    duration_label: "三次徽章轉盤中優先抽未收藏的台灣特有種徽章",
    category: "wheel",
    icon: "🧲",
    repeatable: true,
  },
  {
    product_key: "collection_study_crown",
    name: "收藏・學習進階皇冠",
    price: 360,
    duration_label: "永久收藏皇冠，展示累積答題與連續學習成就",
    category: "collection",
    icon: "👑",
    repeatable: false,
  },
  {
    product_key: "collection_legend_aurora",
    name: "收藏・傳說極光框",
    price: 520,
    duration_label: "稀有永久外框，搭配最高學習等級顯示動態光環",
    category: "collection",
    icon: "🌈",
    repeatable: false,
  },
];

let gameShopCatalogSeeded = false;

async function ensureShopMarketplaceTable(tx: TxSql): Promise<void> {
  await tx`
    CREATE TABLE IF NOT EXISTS shop_market_listings (
      id SERIAL PRIMARY KEY,
      purchase_id INTEGER NOT NULL,
      seller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_key TEXT NOT NULL,
      ask_price INTEGER NOT NULL CHECK (ask_price >= 1),
      status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'sold', 'cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      resolved_at TIMESTAMPTZ
    )
  `;
  await tx`
    CREATE INDEX IF NOT EXISTS idx_shop_market_listings_active
    ON shop_market_listings(status, created_at DESC)
  `;
}

async function ensureGameShopCatalog(tx: TxSql): Promise<void> {
  if (gameShopCatalogSeeded) return;
  for (const item of GAME_SHOP_CATALOG) {
    await tx`
      INSERT INTO shop_prices(product_key, name, price, description)
      VALUES (${item.product_key}, ${item.name}, ${item.price}, ${item.duration_label})
      ON CONFLICT (product_key) DO UPDATE
      SET name = EXCLUDED.name,
          price = EXCLUDED.price,
          description = EXCLUDED.description
    `;
  }
  gameShopCatalogSeeded = true;
}

async function listGameShopProducts(tx: TxSql) {
  await ensureGameShopCatalog(tx);
  const keys = GAME_SHOP_CATALOG.map((item) => item.product_key);
  const priceRows = await tx<
    Array<{ product_key: string; name: string; price: number; duration_label: string }>
  >`
    SELECT product_key, name, price, COALESCE(description, '') AS duration_label
    FROM shop_prices
    WHERE product_key = ANY(${keys}::text[])
  `;
  const priceMap = new Map(priceRows.map((r) => [r.product_key, r]));
  const baseProducts = GAME_SHOP_CATALOG.map((item) => {
    const dbRow = priceMap.get(item.product_key);
    return {
      product_key: item.product_key,
      name: dbRow?.name || item.name,
      price: Number(dbRow?.price ?? item.price),
      duration_label: dbRow?.duration_label || item.duration_label,
      category: item.category,
      icon: item.icon,
      repeatable: item.repeatable,
      theme_id: null as number | null,
      background_color: null as string | null,
      text_color: null as string | null,
    };
  });

  const themes = await tx<
    Array<{ id: number; name: string; description: string; background_color: string; text_color: string; price: number }>
  >`
    SELECT id, name, COALESCE(description, '') AS description, background_color, text_color, price
    FROM grid_themes WHERE is_active = TRUE ORDER BY id
  `;
  const themeProducts = themes.map((t) => ({
    product_key: `grid_theme_${t.id}`,
    name: `25宮格主題 — ${t.name}`,
    price: Number(t.price),
    duration_label: t.description || "永久解鎖自訂 25 宮格個人主題配色",
    category: "grid" as const,
    icon: "🎨",
    repeatable: false,
    theme_id: Number(t.id),
    background_color: t.background_color,
    text_color: t.text_color,
  }));

  return [...baseProducts, ...themeProducts];
}

/* =====================================================================
   Game Question Preferences & Co-op World Boss Raid (Daily 19:00 + Summon)
   ===================================================================== */
const WORLD_BOSS_NAME = "暗夜魔角・坎卜斯 (Krampus)";
const WORLD_BOSS_MAX_HP = 30000;
const WORLD_BOSS_DURATION_MS = 60 * 60 * 1000;
const WORLD_BOSS_SUMMON_WAIT_MS = 60 * 1000;
const WORLD_BOSS_STRIKE_INTERVAL_MS = 5 * 60 * 1000;
const WORLD_BOSS_LOCK_KEY = 91900077;

interface DailyBossProfile {
  name: string;
  image: string;
  element: string;
  accent: string;
  title: string;
}

const DAILY_BOSS_PROFILES: DailyBossProfile[] = [
  { name: "星墜影龍・Nox", image: "/world-boss-nox.svg", element: "shadow", accent: "#8b5cf6", title: "週一幻影龍" },
  { name: "雷霆獨角狼・Volt", image: "/world-boss-volt.svg", element: "storm", accent: "#38bdf8", title: "週二雷霆狼" },
  { name: "熔岩巨人・Cinder", image: "/world-boss-cinder.svg", element: "fire", accent: "#f97316", title: "週三熔岩巨人" },
  { name: "暴風翼獸・Tempest", image: "/world-boss-tempest.svg", element: "wind", accent: "#14b8a6", title: "週四暴風翼獸" },
  { name: "深海王章・Tide", image: "/world-boss-tide.svg", element: "water", accent: "#0ea5e9", title: "週五深海魔王" },
  { name: "森羅巨獸・Ygg", image: "/world-boss-ygg.svg", element: "nature", accent: "#22c55e", title: "週六森林巨獸" },
  { name: "暗夜魔角・坎卜斯", image: "/world-boss-krampus.jpg", element: "dark", accent: "#ef4444", title: "週日暗夜魔角" },
];

function getDailyBossProfile(nowMs = Date.now()): DailyBossProfile {
  const taipeiOffsetMs = 8 * 60 * 60 * 1000;
  const weekday = new Date(nowMs + taipeiOffsetMs).getUTCDay();
  return DAILY_BOSS_PROFILES[weekday === 0 ? 6 : weekday - 1];
}

function getBossProfileForRaid(raid: WorldBossRaidRow | null, fallbackNowMs = Date.now()) {
  if (raid?.boss_name) {
    const named = DAILY_BOSS_PROFILES.find((boss) => raid.boss_name.includes(boss.name) || boss.name.includes(raid.boss_name));
    if (named) return named;
  }
  return getDailyBossProfile(fallbackNowMs);
}

interface WorldBossStoredQuestion {
  id: number;
  question_type: "choice" | "sentence_reorder";
  prompt: string;
  options: string[];
  answer: string;
  explanation?: string;
  category?: string;
  difficulty?: string;
  started_at?: number;
  strike_slot?: number;
  triggered_at?: number;
}

interface WorldBossRaidRow {
  raid_key: string;
  boss_date: string;
  raid_kind: "daily" | "summoned";
  summon_seq: number | null;
  summoned_by_id: number | null;
  summoned_by_name: string;
  opens_at: string | Date;
  ends_at: string | Date;
  boss_name: string;
  max_hp: number;
  current_hp: number;
  status: string;
  defeated_at: string | Date | null;
  created_at: string | Date;
}

interface WorldBossRaidPlayerRow {
  raid_key: string;
  boss_date: string;
  student_id: number;
  lives_remaining: number;
  damage_dealt: number;
  questions_answered: number;
  correct_count: number;
  dodged_count: number;
  boss_hits_taken: number;
  shield_active: boolean;
  max_damage_active: boolean;
  pending_attack_q: WorldBossStoredQuestion | null;
  pending_boss_counter: WorldBossStoredQuestion | null;
  last_strike_slot: number;
  exited_early: boolean;
  settled: boolean;
  reward_points: number;
  reward_badge_spins: number;
  reward_normal_spins: number;
  combo_streak: number;
  best_combo: number;
  rage_charges: number;
  joined_at: string | Date;
  last_active_at: string | Date;
}

let worldBossConstraintChecked = false;

async function ensureWorldBossAndPrefsTables(tx: TxSql): Promise<void> {
  const [exists] = await tx<Array<{ ok: boolean }>>`
    SELECT (
      to_regclass('public.student_game_question_prefs') IS NOT NULL
      AND to_regclass('public.world_boss_spin_credits') IS NOT NULL
      AND to_regclass('public.world_boss_raids') IS NOT NULL
      AND to_regclass('public.world_boss_raid_players') IS NOT NULL
      AND to_regclass('public.world_boss_raid_logs') IS NOT NULL
      AND to_regclass('public.world_boss_summon_seq') IS NOT NULL
    ) AS ok
  `;
  if (!exists?.ok) {
    await tx`
      CREATE TABLE IF NOT EXISTS student_game_question_prefs (
        student_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        mine_bank_id INTEGER,
        mine_scope TEXT NOT NULL DEFAULT '',
        raid_bank_id INTEGER,
        raid_scope TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `;
    await tx`
      CREATE TABLE IF NOT EXISTS world_boss_spin_credits (
        student_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        badge_spins INTEGER NOT NULL DEFAULT 0 CHECK (badge_spins >= 0),
        normal_spins INTEGER NOT NULL DEFAULT 0 CHECK (normal_spins >= 0)
      )
    `;
    await tx`
      CREATE TABLE IF NOT EXISTS world_boss_events (
        boss_date DATE PRIMARY KEY,
        boss_name TEXT NOT NULL DEFAULT '暗夜魔角・坎卜斯 (Krampus)',
        max_hp INTEGER NOT NULL DEFAULT 30000,
        current_hp INTEGER NOT NULL DEFAULT 30000,
        status TEXT NOT NULL DEFAULT 'active',
        defeated_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `;
    await tx`
      CREATE TABLE IF NOT EXISTS world_boss_participants (
        boss_date DATE NOT NULL REFERENCES world_boss_events(boss_date) ON DELETE CASCADE,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        lives_remaining INTEGER NOT NULL DEFAULT 15 CHECK (lives_remaining BETWEEN 0 AND 15),
        damage_dealt INTEGER NOT NULL DEFAULT 0,
        questions_answered INTEGER NOT NULL DEFAULT 0,
        correct_count INTEGER NOT NULL DEFAULT 0,
        dodged_count INTEGER NOT NULL DEFAULT 0,
        boss_hits_taken INTEGER NOT NULL DEFAULT 0,
        pending_attack_q JSONB,
        pending_boss_counter JSONB,
        last_strike_slot INTEGER NOT NULL DEFAULT 0,
        exited_early BOOLEAN NOT NULL DEFAULT FALSE,
        settled BOOLEAN NOT NULL DEFAULT FALSE,
        reward_points INTEGER NOT NULL DEFAULT 0,
        reward_badge_spins INTEGER NOT NULL DEFAULT 0,
        reward_normal_spins INTEGER NOT NULL DEFAULT 0,
        joined_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_active_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (boss_date, student_id)
      )
    `;
    await tx`
      CREATE TABLE IF NOT EXISTS world_boss_attack_logs (
        id SERIAL PRIMARY KEY,
        boss_date DATE NOT NULL,
        student_id INTEGER NOT NULL,
        display_name TEXT NOT NULL,
        action_kind TEXT NOT NULL,
        damage INTEGER NOT NULL DEFAULT 0,
        lives_lost INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `;
    await tx`CREATE SEQUENCE IF NOT EXISTS world_boss_summon_seq START 1`;
    await tx`
      CREATE TABLE IF NOT EXISTS world_boss_raids (
        raid_key TEXT PRIMARY KEY,
        boss_date DATE NOT NULL,
        raid_kind TEXT NOT NULL DEFAULT 'daily' CHECK (raid_kind IN ('daily', 'summoned')),
        summon_seq BIGINT,
        summoned_by_id INTEGER,
        summoned_by_name TEXT NOT NULL DEFAULT '',
        opens_at TIMESTAMPTZ NOT NULL,
        ends_at TIMESTAMPTZ NOT NULL,
        boss_name TEXT NOT NULL DEFAULT '暗夜魔角・坎卜斯 (Krampus)',
        max_hp INTEGER NOT NULL DEFAULT 30000,
        current_hp INTEGER NOT NULL DEFAULT 30000,
        status TEXT NOT NULL DEFAULT 'active',
        defeated_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `;
    await tx`
      CREATE TABLE IF NOT EXISTS world_boss_raid_players (
        raid_key TEXT NOT NULL REFERENCES world_boss_raids(raid_key) ON DELETE CASCADE,
        boss_date DATE NOT NULL,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        lives_remaining INTEGER NOT NULL DEFAULT 15 CHECK (lives_remaining BETWEEN 0 AND 15),
        damage_dealt INTEGER NOT NULL DEFAULT 0,
        questions_answered INTEGER NOT NULL DEFAULT 0,
        correct_count INTEGER NOT NULL DEFAULT 0,
        dodged_count INTEGER NOT NULL DEFAULT 0,
        boss_hits_taken INTEGER NOT NULL DEFAULT 0,
        shield_active BOOLEAN NOT NULL DEFAULT FALSE,
        max_damage_active BOOLEAN NOT NULL DEFAULT FALSE,
        pending_attack_q JSONB,
        pending_boss_counter JSONB,
        last_strike_slot INTEGER NOT NULL DEFAULT 0,
        exited_early BOOLEAN NOT NULL DEFAULT FALSE,
        settled BOOLEAN NOT NULL DEFAULT FALSE,
        reward_points INTEGER NOT NULL DEFAULT 0,
        reward_badge_spins INTEGER NOT NULL DEFAULT 0,
        reward_normal_spins INTEGER NOT NULL DEFAULT 0,
        joined_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_active_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (raid_key, student_id)
      )
    `;
    await tx`
      CREATE TABLE IF NOT EXISTS world_boss_raid_logs (
        id SERIAL PRIMARY KEY,
        raid_key TEXT NOT NULL,
        student_id INTEGER NOT NULL,
        display_name TEXT NOT NULL,
        action_kind TEXT NOT NULL,
        damage INTEGER NOT NULL DEFAULT 0,
        lives_lost INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `;
    await tx`
      INSERT INTO world_boss_raids(
        raid_key, boss_date, raid_kind, opens_at, ends_at,
        boss_name, max_hp, current_hp, status, defeated_at, created_at
      )
      SELECT 'daily:' || boss_date::text, boss_date, 'daily',
             ((boss_date::timestamp + TIME '19:00:00') AT TIME ZONE 'Asia/Taipei'),
             ((boss_date::timestamp + TIME '20:00:00') AT TIME ZONE 'Asia/Taipei'),
             boss_name, max_hp, current_hp, status, defeated_at, created_at
      FROM world_boss_events
      ON CONFLICT (raid_key) DO NOTHING
    `;
    await tx`
      INSERT INTO world_boss_raid_players(
        raid_key, boss_date, student_id, lives_remaining, damage_dealt,
        questions_answered, correct_count, dodged_count, boss_hits_taken,
        pending_attack_q, pending_boss_counter, last_strike_slot,
        exited_early, settled, reward_points, reward_badge_spins,
        reward_normal_spins, joined_at, last_active_at
      )
      SELECT 'daily:' || boss_date::text, boss_date, student_id, lives_remaining, damage_dealt,
             questions_answered, correct_count, dodged_count, boss_hits_taken,
             pending_attack_q, pending_boss_counter, last_strike_slot,
             exited_early, settled, reward_points, reward_badge_spins,
             reward_normal_spins, joined_at, last_active_at
      FROM world_boss_participants
      ON CONFLICT (raid_key, student_id) DO NOTHING
    `;
  }
  await tx`ALTER TABLE world_boss_raid_players ADD COLUMN IF NOT EXISTS combo_streak INTEGER NOT NULL DEFAULT 0`;
  await tx`ALTER TABLE world_boss_raid_players ADD COLUMN IF NOT EXISTS best_combo INTEGER NOT NULL DEFAULT 0`;
  await tx`ALTER TABLE world_boss_raid_players ADD COLUMN IF NOT EXISTS rage_charges INTEGER NOT NULL DEFAULT 0`;
  if (!worldBossConstraintChecked) {
    const [conRow] = await tx<Array<{ definition: string | null }>>`
      SELECT pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conrelid = 'system_point_rewards'::regclass
        AND conname = 'system_point_rewards_source_type_check'
    `;
    if (conRow?.definition && !conRow.definition.includes("world_boss")) {
      await tx`ALTER TABLE system_point_rewards DROP CONSTRAINT IF EXISTS system_point_rewards_source_type_check`;
      await tx`
        ALTER TABLE system_point_rewards ADD CONSTRAINT system_point_rewards_source_type_check
        CHECK (source_type IN ('daily_current_affairs', 'shop_wheel', 'c1_subsite', 'world_boss'))
      `;
    }
    worldBossConstraintChecked = true;
  }
}

/* =====================================================================
   Unified Game Wrong Questions Notebook (shared DB table with CCSS)
   ===================================================================== */
async function ensureGameWrongQuestionsTable(tx: TxSql): Promise<void> {
  const [exists] = await tx<Array<{ ok: boolean }>>`
    SELECT (to_regclass('public.game_wrong_questions') IS NOT NULL) AS ok
  `;
  if (!exists?.ok) {
    await tx`
      CREATE TABLE IF NOT EXISTS game_wrong_questions (
        id SERIAL PRIMARY KEY,
        student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        question_fingerprint TEXT NOT NULL,
        source_game TEXT NOT NULL,
        question_id INTEGER,
        question_type TEXT NOT NULL DEFAULT 'choice',
        category TEXT NOT NULL DEFAULT 'General',
        difficulty TEXT NOT NULL DEFAULT '中級',
        prompt TEXT NOT NULL,
        options JSONB NOT NULL DEFAULT '[]'::jsonb,
        last_response TEXT NOT NULL DEFAULT '',
        correct_answer TEXT NOT NULL,
        explanation TEXT NOT NULL DEFAULT '',
        wrong_count INTEGER NOT NULL DEFAULT 1,
        review_correct_count INTEGER NOT NULL DEFAULT 0,
        reviewed_correct BOOLEAN NOT NULL DEFAULT FALSE,
        last_wrong_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_reviewed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (student_id, question_fingerprint)
      )
    `;
    await tx`
      CREATE INDEX IF NOT EXISTS idx_game_wrong_questions_student_recent
      ON game_wrong_questions(student_id, reviewed_correct, last_wrong_at DESC)
    `;
    // Backfill past sentence_reorder wrong attempts if any exist
    await tx`
      INSERT INTO game_wrong_questions(
        student_id, question_fingerprint, source_game, question_id, question_type,
        category, difficulty, prompt, options, last_response, correct_answer,
        explanation, wrong_count, reviewed_correct, last_wrong_at
      )
      SELECT sra.student_id,
             md5(COALESCE(q.id::text, '') || '::sentence_reorder::' || BTRIM(q.prompt) || '::' || BTRIM(q.answer)),
             'sentence_reorder',
             q.id,
             'sentence_reorder',
             COALESCE(q.category, '句子重組'),
             COALESCE(q.difficulty, '中級'),
             q.prompt,
             COALESCE(q.options, '[]'::jsonb),
             COALESCE(sra.response, ''),
             q.answer,
             COALESCE(q.explanation, ''),
             1,
             FALSE,
             sra.created_at
      FROM sentence_reorder_attempts sra
      JOIN questions q ON q.id = sra.question_id
      WHERE sra.is_correct = FALSE
      ON CONFLICT (student_id, question_fingerprint) DO NOTHING
    `;
  }
}

interface GameWrongQuestionInput {
  source_game:
    | "battle_pvp"
    | "battle_boss"
    | "word_city_mine"
    | "sentence_reorder"
    | "world_boss_attack"
    | "world_boss_counter";
  question_id?: number | null;
  question_type?: string | null;
  category?: string | null;
  difficulty?: string | null;
  prompt: string;
  options?: string[];
  last_response: string;
  correct_answer: string;
  explanation?: string | null;
}

async function recordGameWrongQuestion(
  tx: TxSql,
  studentId: number,
  input: GameWrongQuestionInput
): Promise<void> {
  const prompt = String(input.prompt || "").trim();
  const correctAnswer = String(input.correct_answer || "").trim();
  if (!prompt || !correctAnswer) return;
  const qType = input.question_type === "sentence_reorder" ? "sentence_reorder" : "choice";
  const qId =
    input.question_id !== null && input.question_id !== undefined && Number.isInteger(Number(input.question_id))
      ? Number(input.question_id)
      : null;
  const fingerprint = crypto
    .createHash("sha256")
    .update(`${qId ?? ""}::${qType}::${prompt}::${correctAnswer}`)
    .digest("hex")
    .slice(0, 40);

  await ensureGameWrongQuestionsTable(tx);
  const optionsList = Array.isArray(input.options) ? input.options : [];
  await tx`
    INSERT INTO game_wrong_questions(
      student_id, question_fingerprint, source_game, question_id, question_type,
      category, difficulty, prompt, options, last_response, correct_answer,
      explanation, wrong_count, reviewed_correct, last_wrong_at
    )
    VALUES (
      ${studentId}, ${fingerprint}, ${input.source_game}, ${qId}, ${qType},
      ${String(input.category || "General").trim() || "General"},
      ${String(input.difficulty || "中級").trim() || "中級"},
      ${prompt}, ${tx.json(optionsList as never)},
      ${String(input.last_response || "").trim()}, ${correctAnswer},
      ${String(input.explanation || "").trim()}, 1, FALSE, CURRENT_TIMESTAMP
    )
    ON CONFLICT (student_id, question_fingerprint) DO UPDATE
    SET source_game = EXCLUDED.source_game,
        options = CASE
          WHEN jsonb_array_length(EXCLUDED.options) > 0 THEN EXCLUDED.options
          ELSE game_wrong_questions.options
        END,
        last_response = EXCLUDED.last_response,
        explanation = CASE
          WHEN EXCLUDED.explanation <> '' THEN EXCLUDED.explanation
          ELSE game_wrong_questions.explanation
        END,
        wrong_count = game_wrong_questions.wrong_count + 1,
        reviewed_correct = FALSE,
        last_wrong_at = CURRENT_TIMESTAMP
  `;
}

async function getStudentQuestionPrefs(
  tx: TxSql,
  studentId: number
): Promise<{
  mine_bank_id: number | null;
  mine_scope: string;
  raid_bank_id: number | null;
  raid_scope: string;
}> {
  const [row] = await tx<
    Array<{
      mine_bank_id: number | null;
      mine_scope: string | null;
      raid_bank_id: number | null;
      raid_scope: string | null;
    }>
  >`
    SELECT mine_bank_id, mine_scope, raid_bank_id, raid_scope
    FROM student_game_question_prefs WHERE student_id = ${studentId}
  `;
  return {
    mine_bank_id: row?.mine_bank_id !== null && row?.mine_bank_id !== undefined ? Number(row.mine_bank_id) : null,
    mine_scope: String(row?.mine_scope || ""),
    raid_bank_id: row?.raid_bank_id !== null && row?.raid_bank_id !== undefined ? Number(row.raid_bank_id) : null,
    raid_scope: String(row?.raid_scope || ""),
  };
}

async function fetchAvailableQuestionBanks(tx: TxSql) {
  const rows = await tx<
    Array<{
      bank_id: number;
      bank_name: string;
      scope_name: string;
      q_count: string | number;
    }>
  >`
    SELECT b.id AS bank_id, b.name AS bank_name, BTRIM(COALESCE(q.scope, '')) AS scope_name, COUNT(*) AS q_count
    FROM questions q
    JOIN question_banks b ON b.id = q.bank_id
    LEFT JOIN question_bank_scopes s ON s.bank_id = q.bank_id AND s.name = BTRIM(q.scope)
    WHERE q.is_published = TRUE
      AND q.question_type IN ('choice', 'sentence_reorder')
      AND q.created_for_assignment_id IS NULL
      AND b.is_active = TRUE AND b.deleted_at IS NULL
      AND (s.id IS NULL OR (s.is_active = TRUE AND s.deleted_at IS NULL))
    GROUP BY b.id, b.name, BTRIM(COALESCE(q.scope, ''))
    ORDER BY b.name, BTRIM(COALESCE(q.scope, ''))
  `;
  const bankMap = new Map<
    number,
    { id: number; name: string; question_count: number; scopes: Array<{ name: string; question_count: number }> }
  >();
  for (const r of rows) {
    const bankId = Number(r.bank_id);
    const cnt = Number(r.q_count);
    let entry = bankMap.get(bankId);
    if (!entry) {
      entry = { id: bankId, name: r.bank_name, question_count: 0, scopes: [] };
      bankMap.set(bankId, entry);
    }
    entry.question_count += cnt;
    if (r.scope_name) {
      entry.scopes.push({ name: r.scope_name, question_count: cnt });
    }
  }
  return Array.from(bankMap.values());
}

async function pickPublishedObjectiveQuestions(
  tx: TxSql,
  opts: { limit: number; bankId: number | null; scope: string }
): Promise<
  Array<{
    id: number;
    question_type: string;
    prompt: string;
    options: string[];
    answer: string;
    explanation: string;
    category: string;
    difficulty: string;
  }>
> {
  const hasBank = opts.bankId !== null && Number.isInteger(opts.bankId);
  const cleanScope = String(opts.scope || "").trim();
  const primary = hasBank
    ? await tx<
        Array<{
          id: number;
          question_type: string;
          prompt: string;
          options: string[];
          answer: string;
          explanation: string;
          category: string;
          difficulty: string;
        }>
      >`
        SELECT q.id, q.question_type, q.prompt, q.options, q.answer,
               COALESCE(q.explanation, '') AS explanation, q.category, q.difficulty
        FROM questions q
        LEFT JOIN question_banks b ON b.id = q.bank_id
        LEFT JOIN question_bank_scopes scope ON scope.bank_id = q.bank_id AND scope.name = BTRIM(q.scope)
        WHERE q.is_published = TRUE AND q.question_type IN ('choice', 'sentence_reorder')
          AND q.created_for_assignment_id IS NULL
          AND q.bank_id = ${opts.bankId}
          AND (${cleanScope === ""} OR BTRIM(COALESCE(q.scope, '')) = ${cleanScope})
          AND (b.id IS NULL OR (b.is_active = TRUE AND b.deleted_at IS NULL))
          AND (scope.id IS NULL OR (scope.is_active = TRUE AND scope.deleted_at IS NULL))
        ORDER BY RANDOM() LIMIT ${opts.limit}
      `
    : [];

  if (primary.length >= opts.limit) return primary;

  const excludeIds = primary.map((q) => Number(q.id));
  const needed = opts.limit - primary.length;
  const fallback = await tx<
    Array<{
      id: number;
      question_type: string;
      prompt: string;
      options: string[];
      answer: string;
      explanation: string;
      category: string;
      difficulty: string;
    }>
  >`
    SELECT q.id, q.question_type, q.prompt, q.options, q.answer,
           COALESCE(q.explanation, '') AS explanation, q.category, q.difficulty
    FROM questions q
    LEFT JOIN question_banks b ON b.id = q.bank_id
    LEFT JOIN question_bank_scopes scope ON scope.bank_id = q.bank_id AND scope.name = BTRIM(q.scope)
    WHERE q.is_published = TRUE AND q.question_type IN ('choice', 'sentence_reorder')
      AND q.created_for_assignment_id IS NULL
      AND (NOT (${excludeIds.length > 0}) OR NOT (q.id = ANY(${excludeIds}::int[])))
      AND (q.bank_id IS NULL OR (b.is_active = TRUE AND b.deleted_at IS NULL))
      AND (scope.id IS NULL OR (scope.is_active = TRUE AND scope.deleted_at IS NULL))
    ORDER BY RANDOM() LIMIT ${needed}
  `;
  return [...primary, ...fallback];
}

function getTaipeiWorldBossWindow(nowMs = Date.now()) {
  const taipeiOffsetMs = 8 * 60 * 60 * 1000;
  const taipeiNow = new Date(nowMs + taipeiOffsetMs);
  const y = taipeiNow.getUTCFullYear();
  const m = taipeiNow.getUTCMonth();
  const d = taipeiNow.getUTCDate();
  const bossDate = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const dailyRaidKey = `daily:${bossDate}`;
  const windowStartMs = Date.UTC(y, m, d, 19 - 8, 0, 0);
  const windowEndMs = windowStartMs + WORLD_BOSS_DURATION_MS;
  const forceOpen = process.env.WORLD_BOSS_FORCE_OPEN === "1";
  const inScheduledWindow = nowMs >= windowStartMs && nowMs < windowEndMs;
  const isOpen = forceOpen || inScheduledWindow;
  const nextOpenMs =
    nowMs < windowStartMs
      ? windowStartMs
      : windowStartMs + 24 * 60 * 60 * 1000;
  const effectiveStartMs = inScheduledWindow ? windowStartMs : nowMs;
  const effectiveEndMs = inScheduledWindow ? windowEndMs : nowMs + WORLD_BOSS_DURATION_MS;
  return {
    nowMs,
    bossDate,
    dailyRaidKey,
    windowStartMs,
    windowEndMs,
    isOpen,
    forceOpen,
    phase: isOpen ? "open" : nowMs < windowStartMs ? "upcoming" : "closed",
    msUntilOpen: isOpen ? 0 : Math.max(0, nextOpenMs - nowMs),
    msUntilClose: isOpen ? Math.max(0, effectiveEndMs - nowMs) : 0,
    nextOpenAt: new Date(nextOpenMs).toISOString(),
    windowStartsAt: new Date(effectiveStartMs).toISOString(),
    windowEndsAt: new Date(effectiveEndMs).toISOString(),
  };
}

function computeDueBossStrikeSlot(joinedAt: string | Date, nowMs = Date.now()): number {
  const joinedMs = new Date(joinedAt).getTime();
  if (!Number.isFinite(joinedMs) || nowMs <= joinedMs) return 0;
  return Math.floor((nowMs - joinedMs) / WORLD_BOSS_STRIKE_INTERVAL_MS);
}

async function drawWorldBossQuestion(
  tx: TxSql,
  bankId: number | null,
  scope: string
): Promise<WorldBossStoredQuestion> {
  const rows = await pickPublishedObjectiveQuestions(tx, { limit: 1, bankId, scope });
  if (rows.length === 0) {
    throw new ApiError(409, "目前找不到已發布的選擇題或句子重組題可供攻擊！");
  }
  const q = rows[0];
  return {
    id: Number(q.id),
    question_type: q.question_type === "sentence_reorder" ? "sentence_reorder" : "choice",
    prompt: q.prompt,
    options:
      q.question_type === "sentence_reorder"
        ? scrambleReorderTokens(q.options, q.answer)
        : q.options,
    answer: q.answer,
    explanation: q.explanation,
    category: q.category,
    difficulty: q.difficulty,
  };
}

function computeRaidRewardSourceId(raid: {
  raid_kind: string;
  boss_date: string;
  summon_seq: number | null;
}): number {
  if (raid.raid_kind === "summoned" && raid.summon_seq) {
    return 900000000 + Number(raid.summon_seq);
  }
  return Number(String(raid.boss_date).replaceAll("-", "")) || 1;
}

async function settleWorldBossPlayer(
  tx: TxSql,
  raid: { raid_key: string; raid_kind: string; boss_date: string; summon_seq: number | null },
  studentId: number,
  participant: WorldBossRaidPlayerRow,
  mode: "victory" | "partial"
): Promise<{ points: number; badge_spins: number; normal_spins: number; mode: "victory" | "partial" }> {
  const points =
    mode === "victory" ? 1000 : Math.max(0, Math.round(Number(participant.damage_dealt || 0) * 0.07));
  const badgeSpins = mode === "victory" ? 5 : 0;
  const normalSpins = mode === "victory" ? 0 : 3;
  const sourceId = computeRaidRewardSourceId(raid);

  const [updated] = await tx<Array<{ student_id: number }>>`
    UPDATE world_boss_raid_players
    SET settled = TRUE,
        reward_points = ${points},
        reward_badge_spins = ${badgeSpins},
        reward_normal_spins = ${normalSpins}
    WHERE raid_key = ${raid.raid_key} AND student_id = ${studentId} AND settled = FALSE
    RETURNING student_id
  `;
  if (!updated) {
    return {
      points: Number(participant.reward_points ?? 0),
      badge_spins: Number(participant.reward_badge_spins ?? 0),
      normal_spins: Number(participant.reward_normal_spins ?? 0),
      mode,
    };
  }

  if (points > 0) {
    await tx`
      INSERT INTO system_point_rewards(student_id, source_type, source_id, points)
      VALUES (${studentId}, 'world_boss', ${sourceId}, ${points})
      ON CONFLICT (student_id, source_type, source_id) DO NOTHING
    `;
  }
  if (badgeSpins > 0 || normalSpins > 0) {
    await tx`
      INSERT INTO world_boss_spin_credits(student_id, badge_spins, normal_spins)
      VALUES (${studentId}, ${badgeSpins}, ${normalSpins})
      ON CONFLICT (student_id) DO UPDATE
      SET badge_spins = world_boss_spin_credits.badge_spins + EXCLUDED.badge_spins,
          normal_spins = world_boss_spin_credits.normal_spins + EXCLUDED.normal_spins
    `;
  }
  return { points, badge_spins: badgeSpins, normal_spins: normalSpins, mode };
}

async function advanceWorldBossLifecycle(tx: TxSql): Promise<void> {
  const win = getTaipeiWorldBossWindow();
  const dailyBoss = getDailyBossProfile();
  await tx`
    UPDATE world_boss_raids
    SET status = 'active'
    WHERE status = 'summoning' AND opens_at <= CURRENT_TIMESTAMP
  `;
  await tx`
    UPDATE world_boss_raids
    SET status = 'escaped'
    WHERE status IN ('summoning', 'active') AND ends_at <= CURRENT_TIMESTAMP
  `;
  if (win.isOpen) {
    await tx`
      INSERT INTO world_boss_raids(
        raid_key, boss_date, raid_kind, opens_at, ends_at,
        boss_name, max_hp, current_hp, status
      )
      VALUES (
        ${win.dailyRaidKey}, ${win.bossDate}, 'daily',
        ${win.windowStartsAt}::timestamptz, ${win.windowEndsAt}::timestamptz,
        ${dailyBoss.name}, ${WORLD_BOSS_MAX_HP}, ${WORLD_BOSS_MAX_HP}, 'active'
      )
      ON CONFLICT (raid_key) DO NOTHING
    `;
  }
}

async function getWorldBossSummary(tx: TxSql) {
  await advanceWorldBossLifecycle(tx);
  const win = getTaipeiWorldBossWindow();
  const dailyBoss = getDailyBossProfile();
  const [spot] = await tx<Array<WorldBossRaidRow>>`
    SELECT *, boss_date::text AS boss_date
    FROM world_boss_raids
    WHERE (
      raid_kind = 'summoned'
      AND (status IN ('summoning', 'active') OR ends_at > CURRENT_TIMESTAMP - INTERVAL '2 hours')
    )
    OR raid_key = ${win.dailyRaidKey}
    ORDER BY
      CASE status WHEN 'active' THEN 0 WHEN 'summoning' THEN 1 WHEN 'defeated' THEN 2 ELSE 3 END,
      CASE raid_kind WHEN 'summoned' THEN 0 ELSE 1 END,
      created_at DESC
    LIMIT 1
  `;
  return {
    boss_name: spot?.boss_name || dailyBoss.name,
    boss_image: getBossProfileForRaid(spot).image,
    daily_is_open: win.isOpen,
    daily_phase: win.phase,
    ms_until_daily_open: win.msUntilOpen,
    ms_until_daily_close: win.msUntilClose,
    next_daily_open_at: win.nextOpenAt,
    spotlight_raid: spot
      ? {
          raid_key: spot.raid_key,
          raid_kind: spot.raid_kind,
          summoned_by_name: spot.summoned_by_name,
          boss_name: spot.boss_name,
          max_hp: Number(spot.max_hp),
          current_hp: Number(spot.current_hp),
          status: spot.status,
          opens_at: new Date(spot.opens_at).toISOString(),
          ends_at: new Date(spot.ends_at).toISOString(),
        }
      : null,
  };
}

async function resolveSelectedRaid(
  tx: TxSql,
  requestedRaidKey?: string | null
): Promise<{ raid: WorldBossRaidRow | null; availableRaids: WorldBossRaidRow[] }> {
  await advanceWorldBossLifecycle(tx);
  const win = getTaipeiWorldBossWindow();
  const availableRaids = await tx<Array<WorldBossRaidRow>>`
    SELECT *, boss_date::text AS boss_date
    FROM world_boss_raids
    WHERE raid_key = ${win.dailyRaidKey}
       OR (raid_kind = 'summoned' AND (status IN ('summoning', 'active') OR ends_at > CURRENT_TIMESTAMP - INTERVAL '12 hours'))
    ORDER BY
      CASE status WHEN 'summoning' THEN 0 WHEN 'active' THEN 1 WHEN 'defeated' THEN 2 ELSE 3 END,
      CASE raid_kind WHEN 'summoned' THEN 0 ELSE 1 END,
      created_at DESC
  `;
  const trimmed = String(requestedRaidKey || "").trim();
  const raid =
    (trimmed ? availableRaids.find((r) => r.raid_key === trimmed) : null) ??
    availableRaids[0] ??
    null;
  return { raid, availableRaids };
}

async function buildWorldBossState(
  tx: TxSql,
  studentId: number,
  opts: { touchOnline: boolean; raidKey?: string | null }
) {
  const win = getTaipeiWorldBossWindow();
  await advanceWorldBossLifecycle(tx);

  const unsettledRows = await tx<
    Array<
      WorldBossRaidPlayerRow & {
        r_status: string;
        r_kind: string;
        r_summon_seq: number | null;
        r_ends_at: string | Date;
      }
    >
  >`
    SELECT p.*, p.boss_date::text AS boss_date,
           r.status AS r_status, r.raid_kind AS r_kind, r.summon_seq AS r_summon_seq, r.ends_at AS r_ends_at
    FROM world_boss_raid_players p
    JOIN world_boss_raids r ON r.raid_key = p.raid_key
    WHERE p.student_id = ${studentId} AND p.settled = FALSE
    ORDER BY r.created_at DESC
    FOR UPDATE OF p
  `;

  let latestSettlement: {
    raid_key: string;
    boss_date: string;
    points: number;
    badge_spins: number;
    normal_spins: number;
    mode: "victory" | "partial";
  } | null = null;

  for (const row of unsettledRows) {
    const isDefeated = row.r_status === "defeated";
    const isEnded = row.r_status === "escaped" || Date.now() >= new Date(row.r_ends_at).getTime();
    if (isDefeated && !row.exited_early) {
      const settled = await settleWorldBossPlayer(
        tx,
        {
          raid_key: row.raid_key,
          raid_kind: row.r_kind,
          boss_date: row.boss_date,
          summon_seq: row.r_summon_seq,
        },
        studentId,
        row,
        "victory"
      );
      latestSettlement = { raid_key: row.raid_key, boss_date: row.boss_date, ...settled };
    } else if (isEnded) {
      await tx`
        UPDATE world_boss_raids SET status = 'escaped'
        WHERE raid_key = ${row.raid_key} AND status IN ('summoning', 'active')
      `;
      const settled = await settleWorldBossPlayer(
        tx,
        {
          raid_key: row.raid_key,
          raid_kind: row.r_kind,
          boss_date: row.boss_date,
          summon_seq: row.r_summon_seq,
        },
        studentId,
        row,
        "partial"
      );
      latestSettlement = { raid_key: row.raid_key, boss_date: row.boss_date, ...settled };
    }
  }

  const { raid, availableRaids } = await resolveSelectedRaid(tx, opts.raidKey);
  const activeRaidKey = raid?.raid_key ?? win.dailyRaidKey;

  let [me] = raid
    ? await tx<Array<WorldBossRaidPlayerRow>>`
        SELECT *, boss_date::text AS boss_date
        FROM world_boss_raid_players
        WHERE raid_key = ${raid.raid_key} AND student_id = ${studentId}
      `
    : [];

  const raidNowMs = Date.now();
  const raidIsActive = Boolean(raid && raid.status === "active");
  const raidIsSummoning = Boolean(raid && raid.status === "summoning");

  if (raid && me && opts.touchOnline && raidIsActive) {
    const dueSlot = computeDueBossStrikeSlot(me.joined_at);
    if (
      !me.exited_early &&
      Number(me.lives_remaining) > 0 &&
      !me.pending_attack_q &&
      !me.pending_boss_counter &&
      dueSlot > Number(me.last_strike_slot)
    ) {
      const prefs = await getStudentQuestionPrefs(tx, studentId);
      const counterQ = await drawWorldBossQuestion(tx, prefs.raid_bank_id, prefs.raid_scope);
      const counterPayload = { ...counterQ, strike_slot: dueSlot, triggered_at: Date.now() };
      [me] = await tx<Array<WorldBossRaidPlayerRow>>`
        UPDATE world_boss_raid_players
        SET pending_boss_counter = ${tx.json(counterPayload as never)}, last_active_at = CURRENT_TIMESTAMP
        WHERE raid_key = ${raid.raid_key} AND student_id = ${studentId}
        RETURNING *, boss_date::text AS boss_date
      `;
    } else {
      [me] = await tx<Array<WorldBossRaidPlayerRow>>`
        UPDATE world_boss_raid_players
        SET last_active_at = CURRENT_TIMESTAMP
        WHERE raid_key = ${raid.raid_key} AND student_id = ${studentId}
        RETURNING *, boss_date::text AS boss_date
      `;
    }
  } else if (raid && me && opts.touchOnline) {
    [me] = await tx<Array<WorldBossRaidPlayerRow>>`
      UPDATE world_boss_raid_players
      SET last_active_at = CURRENT_TIMESTAMP
      WHERE raid_key = ${raid.raid_key} AND student_id = ${studentId}
      RETURNING *, boss_date::text AS boss_date
    `;
  }

  const onlinePlayers = raid
    ? await tx<
        Array<{
          student_id: number;
          display_name: string;
          damage_dealt: number;
          lives_remaining: number;
          shield_active: boolean;
          max_damage_active: boolean;
          is_online: boolean;
          system_score: string | number;
        }>
      >`
        SELECT p.student_id, u.display_name, p.damage_dealt, p.lives_remaining,
               p.shield_active, p.max_damage_active,
               (p.last_active_at >= CURRENT_TIMESTAMP - INTERVAL '65 seconds') AS is_online,
               COALESCE((
                 SELECT SUM(pts) FROM (
                   SELECT MAX(COALESCE(earned_points, 0)) AS pts FROM attempts WHERE student_id = p.student_id GROUP BY question_id
                 ) a
               ), 0) AS system_score
        FROM world_boss_raid_players p
        JOIN users u ON u.id = p.student_id
        WHERE p.raid_key = ${raid.raid_key}
        ORDER BY (p.last_active_at >= CURRENT_TIMESTAMP - INTERVAL '65 seconds') DESC, p.damage_dealt DESC
        LIMIT 40
      `
    : [];

  const logs = raid
    ? await tx<
        Array<{
          id: number;
          student_id: number;
          display_name: string;
          action_kind: string;
          damage: number;
          lives_lost: number;
          created_at: string;
        }>
      >`
        SELECT id, student_id, display_name, action_kind, damage, lives_lost, created_at
        FROM world_boss_raid_logs
        WHERE raid_key = ${raid.raid_key}
        ORDER BY id DESC LIMIT 18
      `
    : [];

  const sanitizeQ = (q: WorldBossStoredQuestion | null) =>
    q
      ? {
          id: q.id,
          question_type: q.question_type,
          prompt: q.prompt,
          options: q.options,
          category: q.category || "General",
          difficulty: q.difficulty || "中級",
        }
      : null;

  const nextStrikeInMs = me
    ? Math.max(
        0,
        (Number(me.last_strike_slot) + 1) * WORLD_BOSS_STRIKE_INTERVAL_MS -
          (raidNowMs - new Date(me.joined_at).getTime())
      )
    : WORLD_BOSS_STRIKE_INTERVAL_MS;

  const opensAtIso = raid ? new Date(raid.opens_at).toISOString() : win.nextOpenAt;
  const endsAtIso = raid ? new Date(raid.ends_at).toISOString() : win.windowEndsAt;
  const msUntilOpen = raid
    ? raidIsSummoning
      ? Math.max(0, new Date(raid.opens_at).getTime() - raidNowMs)
      : 0
    : win.msUntilOpen;
  const msUntilClose = raid && raidIsActive
    ? Math.max(0, new Date(raid.ends_at).getTime() - raidNowMs)
    : 0;

  const phase = raid
    ? raid.status === "defeated"
      ? "defeated"
      : raidIsSummoning
        ? "summoning"
        : raidIsActive
          ? "open"
          : "closed"
    : win.phase;

  return {
    raid_key: activeRaidKey,
    raid_kind: (raid?.raid_kind ?? "daily") as "daily" | "summoned",
    summoned_by_name: raid?.summoned_by_name || "",
    boss_date: raid?.boss_date || win.bossDate,
    boss_name: raid?.boss_name || getDailyBossProfile().name,
    boss_image: getBossProfileForRaid(raid).image,
    is_open: raidIsActive,
    is_summoning: raidIsSummoning,
    daily_is_open: win.isOpen,
    force_open: win.forceOpen,
    phase,
    ms_until_open: msUntilOpen,
    ms_until_close: msUntilClose,
    ms_until_daily_open: win.msUntilOpen,
    next_open_at: opensAtIso,
    window_ends_at: endsAtIso,
    next_daily_open_at: win.nextOpenAt,
    server_now_ms: raidNowMs,
    available_raids: availableRaids.map((r) => ({
      raid_key: r.raid_key,
      raid_kind: r.raid_kind,
      summoned_by_name: r.summoned_by_name || "",
      boss_date: String(r.boss_date),
      boss_name: String(r.boss_name),
      max_hp: Number(r.max_hp),
      current_hp: Number(r.current_hp),
      status: String(r.status),
      opens_at: new Date(r.opens_at).toISOString(),
      ends_at: new Date(r.ends_at).toISOString(),
    })),
    event: raid
      ? {
          boss_date: String(raid.boss_date),
          boss_name: String(raid.boss_name),
          max_hp: Number(raid.max_hp),
          current_hp: Number(raid.current_hp),
          status: String(raid.status),
          defeated_at: raid.defeated_at ? new Date(raid.defeated_at).toISOString() : null,
        }
      : {
          boss_date: win.bossDate,
          boss_name: getDailyBossProfile().name,
          max_hp: WORLD_BOSS_MAX_HP,
          current_hp: WORLD_BOSS_MAX_HP,
          status: win.isOpen ? "active" : "upcoming",
          defeated_at: null,
        },
    participant: me
      ? {
          lives_remaining: Number(me.lives_remaining),
          max_lives: 15,
          damage_dealt: Number(me.damage_dealt),
          questions_answered: Number(me.questions_answered),
          correct_count: Number(me.correct_count),
          dodged_count: Number(me.dodged_count),
          boss_hits_taken: Number(me.boss_hits_taken),
          combo_streak: Number(me.combo_streak || 0),
          best_combo: Number(me.best_combo || 0),
          rage_charges: Number(me.rage_charges || 0),
          shield_active: Boolean(me.shield_active),
          max_damage_active: Boolean(me.max_damage_active),
          exited_early: Boolean(me.exited_early),
          settled: Boolean(me.settled),
          reward_points: Number(me.reward_points),
          reward_badge_spins: Number(me.reward_badge_spins),
          reward_normal_spins: Number(me.reward_normal_spins),
          pending_attack_q: sanitizeQ(me.pending_attack_q),
          pending_boss_counter: sanitizeQ(me.pending_boss_counter),
          next_strike_in_ms: nextStrikeInMs,
        }
      : null,
    online_players: onlinePlayers.map((op) => ({
      student_id: Number(op.student_id),
      display_name: op.display_name,
      damage_dealt: Number(op.damage_dealt),
      lives_remaining: Number(op.lives_remaining),
      shield_active: Boolean(op.shield_active),
      max_damage_active: Boolean(op.max_damage_active),
      is_online: Boolean(op.is_online),
      system_score: Number(op.system_score),
    })),
    recent_logs: logs,
    latest_settlement: latestSettlement,
  };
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

    if (apiPath === "/api/rankings" && method === "GET") {
      const user = requireStudent(request);
      const category = ["overall", "battle", "boss", "reorder", "city"].includes(url.searchParams.get("category") || "")
        ? (url.searchParams.get("category") as "overall" | "battle" | "boss" | "reorder" | "city")
        : "overall";
      const period = ["today", "week", "all"].includes(url.searchParams.get("period") || "")
        ? (url.searchParams.get("period") as "today" | "week" | "all")
        : "all";
      const db = requireDb();
      const payload = await db.begin(async (tx) => {
        let rows: Array<{ student_id: number; display_name: string; score: string | number; detail?: string }> = [];
        if (category === "boss") {
          if (period === "today") {
            rows = await tx`
              SELECT p.student_id, u.display_name,
                     SUM(p.damage_dealt) AS score,
                     CONCAT(MAX(p.correct_count), ' 題答對') AS detail
              FROM world_boss_raid_players p
              JOIN users u ON u.id = p.student_id
              WHERE p.joined_at >= (date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei')
              GROUP BY p.student_id, u.display_name
              ORDER BY score DESC LIMIT 30
            `;
          } else if (period === "week") {
            rows = await tx`
              SELECT p.student_id, u.display_name,
                     SUM(p.damage_dealt) AS score,
                     CONCAT(MAX(p.correct_count), ' 題答對') AS detail
              FROM world_boss_raid_players p
              JOIN users u ON u.id = p.student_id
              WHERE p.joined_at >= CURRENT_TIMESTAMP - INTERVAL '7 days'
              GROUP BY p.student_id, u.display_name
              ORDER BY score DESC LIMIT 30
            `;
          } else {
            rows = await tx`
              SELECT p.student_id, u.display_name,
                     SUM(p.damage_dealt) AS score,
                     CONCAT(MAX(p.correct_count), ' 題答對') AS detail
              FROM world_boss_raid_players p
              JOIN users u ON u.id = p.student_id
              GROUP BY p.student_id, u.display_name
              ORDER BY score DESC LIMIT 30
            `;
          }
        } else if (category === "reorder") {
          if (period === "today") {
            rows = await tx`
              SELECT a.student_id, u.display_name,
                     COUNT(*) AS score,
                     CONCAT(COALESCE(SUM(a.coins_awarded), 0), ' 遊戲幣') AS detail
              FROM sentence_reorder_attempts a
              JOIN users u ON u.id = a.student_id
              WHERE a.is_correct = TRUE
                AND a.created_at >= (date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei')
              GROUP BY a.student_id, u.display_name
              ORDER BY score DESC LIMIT 30
            `;
          } else if (period === "week") {
            rows = await tx`
              SELECT a.student_id, u.display_name,
                     COUNT(*) AS score,
                     CONCAT(COALESCE(SUM(a.coins_awarded), 0), ' 遊戲幣') AS detail
              FROM sentence_reorder_attempts a
              JOIN users u ON u.id = a.student_id
              WHERE a.is_correct = TRUE AND a.created_at >= CURRENT_TIMESTAMP - INTERVAL '7 days'
              GROUP BY a.student_id, u.display_name
              ORDER BY score DESC LIMIT 30
            `;
          } else {
            rows = await tx`
              SELECT a.student_id, u.display_name,
                     COUNT(*) AS score,
                     CONCAT(COALESCE(SUM(a.coins_awarded), 0), ' 遊戲幣') AS detail
              FROM sentence_reorder_attempts a
              JOIN users u ON u.id = a.student_id
              WHERE a.is_correct = TRUE
              GROUP BY a.student_id, u.display_name
              ORDER BY score DESC LIMIT 30
            `;
          }
        } else if (category === "city") {
          rows = await tx`
            SELECT t.owner_id AS student_id, u.display_name,
                   COUNT(*) AS score,
                   '目前領地數' AS detail
            FROM word_city_tiles t
            JOIN users u ON u.id = t.owner_id
            WHERE t.owner_id IS NOT NULL
            GROUP BY t.owner_id, u.display_name
            ORDER BY score DESC LIMIT 30
          `;
        } else if (category === "battle") {
          if (period === "today") {
            rows = await tx`
              SELECT br.student_id, u.display_name,
                     SUM(br.game_points) AS score,
                     CONCAT(COUNT(*), ' 場對戰') AS detail
              FROM battle_rewards br
              JOIN battle_rooms r ON r.id = br.room_id
              JOIN users u ON u.id = br.student_id
              WHERE r.finished_at >= (date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei')
              GROUP BY br.student_id, u.display_name
              ORDER BY score DESC LIMIT 30
            `;
          } else if (period === "week") {
            rows = await tx`
              SELECT br.student_id, u.display_name,
                     SUM(br.game_points) AS score,
                     CONCAT(COUNT(*), ' 場對戰') AS detail
              FROM battle_rewards br
              JOIN battle_rooms r ON r.id = br.room_id
              JOIN users u ON u.id = br.student_id
              WHERE r.finished_at >= CURRENT_TIMESTAMP - INTERVAL '7 days'
              GROUP BY br.student_id, u.display_name
              ORDER BY score DESC LIMIT 30
            `;
          } else {
            rows = await tx`
              SELECT bs.student_id, u.display_name,
                     bs.score AS score,
                     CONCAT(bs.games_played, ' 場對戰') AS detail
              FROM battle_scores bs
              JOIN users u ON u.id = bs.student_id
              ORDER BY bs.score DESC LIMIT 30
            `;
          }
        } else {
          if (period === "today" || period === "week") {
            if (period === "today") {
              rows = await tx`
                SELECT br.student_id, u.display_name,
                       SUM(br.game_points) AS score,
                       CONCAT(COUNT(*), ' 場對戰') AS detail
                FROM battle_rewards br
                JOIN battle_rooms r ON r.id = br.room_id
                JOIN users u ON u.id = br.student_id
                WHERE r.finished_at >= (date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei')
                GROUP BY br.student_id, u.display_name
                ORDER BY score DESC LIMIT 30
              `;
            } else {
              rows = await tx`
                SELECT br.student_id, u.display_name,
                       SUM(br.game_points) AS score,
                       CONCAT(COUNT(*), ' 場對戰') AS detail
                FROM battle_rewards br
                JOIN battle_rooms r ON r.id = br.room_id
                JOIN users u ON u.id = br.student_id
                WHERE r.finished_at >= CURRENT_TIMESTAMP - INTERVAL '7 days'
                GROUP BY br.student_id, u.display_name
                ORDER BY score DESC LIMIT 30
              `;
            }
          } else {
            rows = await tx`
              SELECT bs.student_id, u.display_name,
                     bs.score AS score,
                     CONCAT(bs.games_played, ' 場對戰') AS detail
              FROM battle_scores bs
              JOIN users u ON u.id = bs.student_id
              ORDER BY bs.score DESC LIMIT 30
            `;
          }
        }
        const entries = rows.map((row, index) => ({
          student_id: Number(row.student_id),
          display_name: row.display_name,
          score: Number(row.score ?? 0),
          detail: row.detail ? String(row.detail) : undefined,
          rank: index + 1,
        }));
        const myEntry = entries.find((entry) => entry.student_id === user.id) ??
          null;
        return { category, period, entries, my_entry: myEntry };
      });
      return jsonResponse(payload);
    }

    if (apiPath === "/api/daily-chest/claim" && method === "POST") {
      const user = requireStudent(request);
      const db = requireDb();
      const result = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        const bossDate = getTaipeiWorldBossWindow().bossDate;
        const sourceKey = `daily_chest:${bossDate}`;
        const [existing] = await tx<Array<{ id: number }>>`
          SELECT id FROM shop_wallet_rewards
          WHERE student_id = ${user.id} AND source_key = ${sourceKey}
          LIMIT 1
        `;
        if (existing) throw new ApiError(409, "今天的學習寶箱已領取。");
        await tx`
          INSERT INTO shop_wallet_rewards(student_id, source_key, points)
          VALUES (${user.id}, ${sourceKey}, 50)
          ON CONFLICT DO NOTHING
        `;
        const score = await studentScore(tx, user.id);
        const nextShopBalance = await shopBalance(tx, user.id, score);
        return { ok: true, reward: 50, shop_balance: nextShopBalance };
      });
      return jsonResponse(result);
    }

    if (apiPath === "/api/reward-map/claim" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ day?: number }>(request);
      const requestedDay = Number(body.day);
      const db = requireDb();
      const result = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        const bossDate = getTaipeiWorldBossWindow().bossDate;
        const [streakRow] = await tx<Array<{ streak: string | number }>>`
          SELECT COALESCE(MAX(streak_day), 0) AS streak
          FROM daily_login_rewards
          WHERE student_id = ${user.id}
        `;
        const streak = Number(streakRow?.streak ?? 0);
        const currentStep = streak > 0 ? ((streak - 1) % 7) + 1 : 1;
        if (!Number.isInteger(requestedDay) || requestedDay < 1 || requestedDay > 7) {
          throw new ApiError(400, "獎勳地圖節點無效。");
        }
        if (requestedDay !== currentStep) {
          throw new ApiError(409, `目前只能領取第 ${currentStep} 天獎勳。`);
        }
        const [dailyReorderRow] = await tx<Array<{ count: string | number }>>`
          SELECT COUNT(*) AS count FROM sentence_reorder_attempts
          WHERE student_id = ${user.id} AND is_correct = TRUE
            AND created_at >= (date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei')
        `;
        const [dailyBossRow] = await tx<Array<{ count: string | number }>>`
          SELECT COUNT(*) AS count FROM battle_boss_rooms
          WHERE student_id = ${user.id} AND status = 'completed'
            AND finished_at >= (date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei')
        `;
        const dailyCount =
          Number(dailyReorderRow?.count ?? 0) +
          Number(dailyBossRow?.count ?? 0) * 5;
        if (dailyCount < 10) {
          throw new ApiError(400, `今日還需完成 ${10 - dailyCount} 題才能領取獎勳。`);
        }
        const sourceKey = `reward_map:${bossDate}:day:${requestedDay}`;
        const [existing] = await tx<Array<{ id: number }>>`
          SELECT id FROM shop_wallet_rewards
          WHERE student_id = ${user.id} AND source_key = ${sourceKey}
          LIMIT 1
        `;
        if (existing) throw new ApiError(409, "今天的獎勳節點已領取。");
        const rewards = [20, 30, 40, 60, 80, 100, 150];
        const reward = rewards[requestedDay - 1];
        await tx`
          INSERT INTO shop_wallet_rewards(student_id, source_key, points)
          VALUES (${user.id}, ${sourceKey}, ${reward})
          ON CONFLICT DO NOTHING
        `;
        if (requestedDay === 7) {
          await tx`
            INSERT INTO grid_reward_spin_credits(student_id, available_spins)
            VALUES (${user.id}, 1)
            ON CONFLICT (student_id) DO UPDATE
            SET available_spins = grid_reward_spin_credits.available_spins + 1
          `;
        }
        const score = await studentScore(tx, user.id);
        const nextShopBalance = await shopBalance(tx, user.id, score);
        return {
          ok: true,
          day: requestedDay,
          reward,
          wheel_awarded: requestedDay === 7,
          shop_balance: nextShopBalance,
        };
      });
      return jsonResponse(result);
    }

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
        await ensureWorldBossAndPrefsTables(tx);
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
              world_boss_badge: bd.world_boss_badge,
              world_boss_normal: bd.world_boss_normal,
            },
            animal_badge: animalBadge,
          };
        }

        const score = await studentScore(tx, user.id);
        await ensureWorldBossAndPrefsTables(tx);
        const [battleFree] = await tx<Array<{ room_id: number }>>`
          SELECT br.room_id FROM battle_rewards br
          WHERE br.student_id = ${user.id} AND br.free_wheel_awarded = TRUE
            AND NOT EXISTS (
              SELECT 1 FROM wheel_spins ws
              WHERE ws.student_id = br.student_id AND ws.wheel_type = 'battle' AND ws.battle_id = br.room_id
            )
          ORDER BY br.room_id LIMIT 1 FOR UPDATE
        `;
        const [wbNormalCredit] =
          mode === "points"
            ? await tx<Array<{ normal_spins: number }>>`
                SELECT normal_spins FROM world_boss_spin_credits
                WHERE student_id = ${user.id} AND normal_spins > 0 FOR UPDATE
              `
            : [];
        const [wbBadgeCredit] =
          mode === "badge"
            ? await tx<Array<{ badge_spins: number }>>`
                SELECT badge_spins FROM world_boss_spin_credits
                WHERE student_id = ${user.id} AND badge_spins > 0 FOR UPDATE
              `
            : [];
        const [gridCredit] =
          !battleFree && !wbNormalCredit && !wbBadgeCredit
            ? await tx<Array<{ available_spins: number }>>`
                SELECT available_spins FROM grid_reward_spin_credits
                WHERE student_id = ${user.id} AND available_spins > 0 FOR UPDATE
              `
            : [];
        const [streakFree] =
          !battleFree && !wbNormalCredit && !wbBadgeCredit && !gridCredit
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

        if (wbNormalCredit) {
          await tx`
            UPDATE world_boss_spin_credits
            SET normal_spins = normal_spins - 1
            WHERE student_id = ${user.id} AND normal_spins > 0
          `;
          wheelType = "grid";
        } else if (battleFree) {
          wheelType = "battle";
        } else if (wbBadgeCredit) {
          await tx`
            UPDATE world_boss_spin_credits
            SET badge_spins = badge_spins - 1
            WHERE student_id = ${user.id} AND badge_spins > 0
          `;
          wheelType = "grid";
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
            world_boss_badge: nextBd.world_boss_badge,
            world_boss_normal: nextBd.world_boss_normal,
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
          if (!response || response.length > 2000) throw new ApiError(400, "請選擇或組成有效答案。");
          if (q.question_type !== "sentence_reorder" && !q.options.includes(response)) {
            throw new ApiError(400, "答案不在本題選項內。");
          }
          const elapsedMs = computeFairElapsedMs(room.round_started_at, body.client_elapsed_ms);
          entry = {
            question_index: currQ,
            response,
            is_correct: isBattleOrMineResponseCorrect(q.question_type, response, q.answer),
            elapsed_ms: elapsedMs,
            pass_card_used: false,
          };
          if (!entry.is_correct) {
            await recordGameWrongQuestion(tx, user.id, {
              source_game: "battle_boss",
              question_id: q.id ?? null,
              question_type: q.question_type || "choice",
              category: q.category || "英語對戰",
              difficulty: q.difficulty || "中級",
              prompt: q.prompt,
              options: q.options || [],
              last_response: response,
              correct_answer: q.answer,
              explanation: q.explanation || "",
            });
          }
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
          const correctCount = answers.filter((a) => a.is_correct).length;
          const gamePoints =
            (won ? boss.win_game_points : boss.lose_game_points) + correctCount * 5;
          const shopPoints = (won ? boss.win_shop_points : 0) + correctCount * 3;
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
              const validResp = Boolean(
                q && respText && (q.question_type === "sentence_reorder" || q.options.includes(respText))
              );
              const isCorrect = Boolean(
                validResp && isBattleOrMineResponseCorrect(q.question_type, respText, q.answer)
              );
              await tx`
                INSERT INTO battle_answers(room_id, question_index, student_id, response, is_correct, elapsed_ms, pass_card_used)
                VALUES (${roomId}, ${i}, ${user.id}, ${validResp ? respText : ""}, ${isCorrect}, ${elapsedMs}, FALSE)
                ON CONFLICT DO NOTHING
              `;
              if (q && !isCorrect) {
                await recordGameWrongQuestion(tx, user.id, {
                  source_game: "battle_pvp",
                  question_id: q.id ?? null,
                  question_type: q.question_type || "choice",
                  category: q.category || "英語對戰",
                  difficulty: q.difficulty || "中級",
                  prompt: q.prompt,
                  options: q.options || [],
                  last_response: validResp ? respText : "未作答 / 超時",
                  correct_answer: q.answer,
                  explanation: q.explanation || "",
                });
              }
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
        if (question.question_type !== "sentence_reorder" && !question.options.includes(response)) {
          throw new ApiError(400, "答案不在本題選項內。");
        }
        const elapsed = computeFairElapsedMs(room.round_started_at, body.client_elapsed_ms);
        const isCorrect = isBattleOrMineResponseCorrect(
          question.question_type,
          response,
          question.answer
        );
        await tx`
          INSERT INTO battle_answers(room_id, question_index, student_id, response, is_correct, elapsed_ms)
          VALUES (${roomId}, ${currQ}, ${user.id}, ${response}, ${isCorrect}, ${elapsed})
        `;
        if (!isCorrect) {
          await recordGameWrongQuestion(tx, user.id, {
            source_game: "battle_pvp",
            question_id: question.id ?? null,
            question_type: question.question_type || "choice",
            category: question.category || "英語對戰",
            difficulty: question.difficulty || "中級",
            prompt: question.prompt,
            options: question.options || [],
            last_response: response,
            correct_answer: question.answer,
            explanation: question.explanation || "",
          });
        }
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
        await ensureGridClaimsAllowFreeFills(tx);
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
        const balance = await gameWalletBalance(tx, user.id);
        await tx`
          UPDATE grid_boards SET completed_lines = ${complete}, last_move_at = CURRENT_TIMESTAMP
          WHERE id = ${boardId}
        `;
        if (!freePurchase) {
          await tx`
            INSERT INTO grid_wallet_claims(student_id, board_id, cell_index, amount_spent, request_id, completed_lines, reward_spins, shop_points)
            VALUES (${user.id}, ${boardId}, ${cellIndex}, 0, ${requestId}, ${newLines}, ${spins}, ${shopPoints})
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
      if (mode === "expand" && cost !== 10 && cost !== 25) {
        throw new ApiError(400, "擴張費用僅限 10 或 25 遊戲幣。");
      }
      if (mode === "bomb" && cost !== 15 && cost !== 30) {
        throw new ApiError(400, "爆彈費用僅限 15 或 30 遊戲幣。");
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
          const ownedForRange = await tx<Array<{ x: number; y: number }>>`
            SELECT x, y FROM word_city_tiles WHERE owner_id = ${user.id}
          `;
          const inRange = ownedForRange.some(
            (tile) => hexDistance(Number(tile.x), Number(tile.y), x, y) <= WORD_CITY_ATTACK_RANGE
          );
          if (!inRange) {
            throw new ApiError(400, `精準突襲僅能攻擊己方領地 ${WORD_CITY_ATTACK_RANGE} 格內的目標。`);
          }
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
          let radius = 1;
          let power = 1;
          if (mode === "expand") {
            if (cost === 25) {
              radius = 2;
              power = 2;
            }
          } else {
            if (cost === 30) {
              radius = 2;
              power = 3;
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
          await ensureWorldBossAndPrefsTables(tx);
          const prefs = await getStudentQuestionPrefs(tx, user.id);
          const rawQs = await pickPublishedObjectiveQuestions(tx, {
            limit: 3,
            bankId: prefs.mine_bank_id,
            scope: prefs.mine_scope,
          });
          if (rawQs.length < 3) throw new ApiError(409, "地雷挑戰需要至少 3 題已發布的選擇題或句子重組題。");
          const qs = rawQs.map((q) => ({
            id: q.id,
            question_type: q.question_type || "choice",
            prompt: q.prompt,
            options:
              q.question_type === "sentence_reorder"
                ? scrambleReorderTokens(q.options, q.answer)
                : q.options,
            answer: q.answer,
            category: q.category || "Word City 地雷",
            difficulty: q.difficulty || "中級",
            explanation: q.explanation || "",
          }));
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
          questions: Array<{
            id: number;
            question_type?: string;
            prompt?: string;
            options?: string[];
            answer: string;
            category?: string;
            difficulty?: string;
            explanation?: string;
          }>;
        }>>`
          SELECT * FROM word_city_mine_challenges
          WHERE id = ${challengeId} AND student_id = ${user.id} FOR UPDATE
        `;
        if (!ch) throw new ApiError(404, "找不到地雷挑戰。");
        if (ch.status !== "pending") return { status: ch.status, correct_count: ch.correct_count };
        for (const q of ch.questions) {
          if (!(String(q.id) in responses)) throw new ApiError(400, "請完成三題地雷挑戰。");
        }
        let correctCount = 0;
        for (const q of ch.questions) {
          const respStr = String(responses[String(q.id)] || "").trim();
          const ok = isBattleOrMineResponseCorrect(
            q.question_type || "choice",
            respStr,
            q.answer
          );
          if (ok) {
            correctCount += 1;
          } else {
            await recordGameWrongQuestion(tx, user.id, {
              source_game: "word_city_mine",
              question_id: q.id ?? null,
              question_type: q.question_type || "choice",
              category: q.category || "Word City 地雷",
              difficulty: q.difficulty || "中級",
              prompt: String(q.prompt || ""),
              options: Array.isArray(q.options) ? q.options : [],
              last_response: respStr,
              correct_answer: q.answer,
              explanation: q.explanation || "",
            });
          }
        }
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

    // Sentence Reorder Arena endpoints
    if (apiPath === "/api/reorder/questions" && method === "GET") {
      const user = requireStudent(request);
      const db = requireDb();
      const resPayload = await db.begin(async (tx) => {
        await ensureReorderTable(tx);
        const rows = await tx<Array<{
          id: number;
          prompt: string;
          options: string[];
          answer: string;
          category: string;
          difficulty: string;
          bank_name: string | null;
          already_solved: boolean;
        }>>`
          SELECT q.id, q.prompt, q.options, q.answer, q.category, q.difficulty,
                 COALESCE(b.name, '精選題庫') AS bank_name,
                 COALESCE(a.is_correct, FALSE) AS already_solved
          FROM questions q
          LEFT JOIN question_banks b ON b.id = q.bank_id
          LEFT JOIN question_bank_scopes scope ON scope.bank_id = q.bank_id
               AND scope.name = BTRIM(q.scope)
          LEFT JOIN sentence_reorder_attempts a ON a.question_id = q.id AND a.student_id = ${user.id}
          WHERE q.is_published = TRUE
            AND q.question_type = 'sentence_reorder'
            AND q.created_for_assignment_id IS NULL
            AND (q.bank_id IS NULL OR (b.is_active = TRUE AND b.deleted_at IS NULL))
            AND (scope.id IS NULL OR (scope.is_active = TRUE AND scope.deleted_at IS NULL))
          ORDER BY COALESCE(a.is_correct, FALSE) ASC, RANDOM()
          LIMIT 15
        `;
        const [statsRow] = await tx<Array<{
          total_published: string | number;
          solved_count: string | number;
          total_coins: string | number;
          total_shop_points: string | number;
        }>>`
          SELECT
            (SELECT COUNT(*) FROM questions q
             LEFT JOIN question_banks b ON b.id = q.bank_id
             LEFT JOIN question_bank_scopes scope ON scope.bank_id = q.bank_id AND scope.name = BTRIM(q.scope)
             WHERE q.is_published = TRUE AND q.question_type = 'sentence_reorder'
               AND q.created_for_assignment_id IS NULL
               AND (q.bank_id IS NULL OR (b.is_active = TRUE AND b.deleted_at IS NULL))
               AND (scope.id IS NULL OR (scope.is_active = TRUE AND scope.deleted_at IS NULL))) AS total_published,
            (SELECT COUNT(*) FROM sentence_reorder_attempts
             WHERE student_id = ${user.id} AND is_correct = TRUE) AS solved_count,
            (SELECT COALESCE(SUM(coins_awarded), 0) FROM sentence_reorder_attempts
             WHERE student_id = ${user.id}) AS total_coins,
            (SELECT COALESCE(SUM(shop_points_awarded), 0) FROM sentence_reorder_attempts
             WHERE student_id = ${user.id}) AS total_shop_points
        `;
        const solvedCount = Number(statsRow?.solved_count ?? 0);
        return {
          questions: rows.map((row) => ({
            id: Number(row.id),
            prompt: row.prompt,
            tokens: scrambleReorderTokens(row.options, row.answer),
            category: row.category,
            difficulty: row.difficulty,
            bank_name: row.bank_name || "精選題庫",
            already_solved: Boolean(row.already_solved),
          })),
          stats: {
            total_published: Number(statsRow?.total_published ?? 0),
            solved_count: solvedCount,
            total_coins_earned: Number(statsRow?.total_coins ?? 0),
            total_shop_points_earned: Number(statsRow?.total_shop_points ?? 0),
            next_wheel_remaining: 3 - (solvedCount % 3),
          },
        };
      });
      return jsonResponse(resPayload);
    }

    if (apiPath === "/api/reorder/submit" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ question_id?: number; response?: string }>(request);
      const questionId = Number(body.question_id);
      const responseText = normalizeReorderSentence(body.response);
      if (!Number.isInteger(questionId) || questionId <= 0) {
        throw new ApiError(400, "題目編號無效。");
      }
      if (!responseText || responseText.length > 2000) {
        throw new ApiError(400, "請先點擊字詞片語組成完整句子再送出。");
      }
      const db = requireDb();
      const submitRes = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        await ensureReorderTable(tx);
        const [q] = await tx<Array<{
          id: number;
          prompt: string;
          options: string[];
          answer: string;
          explanation: string;
          category: string;
          difficulty: string;
        }>>`
          SELECT q.id, q.prompt, q.options, q.answer, COALESCE(q.explanation, '') AS explanation,
                 COALESCE(q.category, '句子重組') AS category,
                 COALESCE(q.difficulty, '中級') AS difficulty
          FROM questions q
          LEFT JOIN question_banks b ON b.id = q.bank_id
          LEFT JOIN question_bank_scopes scope ON scope.bank_id = q.bank_id AND scope.name = BTRIM(q.scope)
          WHERE q.id = ${questionId}
            AND q.is_published = TRUE
            AND q.question_type = 'sentence_reorder'
            AND q.created_for_assignment_id IS NULL
            AND (q.bank_id IS NULL OR (b.is_active = TRUE AND b.deleted_at IS NULL))
            AND (scope.id IS NULL OR (scope.is_active = TRUE AND scope.deleted_at IS NULL))
        `;
        if (!q) throw new ApiError(404, "找不到可用的句子重組題目。");
        const isCorrect = isBattleOrMineResponseCorrect("sentence_reorder", responseText, q.answer);
        if (!isCorrect) {
          await recordGameWrongQuestion(tx, user.id, {
            source_game: "sentence_reorder",
            question_id: q.id,
            question_type: "sentence_reorder",
            category: q.category || "句子重組",
            difficulty: q.difficulty || "中級",
            prompt: q.prompt,
            options: scrambleReorderTokens(q.options, q.answer),
            last_response: responseText,
            correct_answer: normalizeReorderSentence(q.answer),
            explanation: q.explanation || "",
          });
        }
        const [existingAttempt] = await tx<Array<{ is_correct: boolean }>>`
          SELECT is_correct FROM sentence_reorder_attempts
          WHERE student_id = ${user.id} AND question_id = ${questionId}
          FOR UPDATE
        `;
        const alreadySolvedBefore = Boolean(existingAttempt?.is_correct);
        let coinsAwarded = 0;
        let shopPointsAwarded = 0;
        let wheelAwarded = false;
        let walletBalance: number | undefined;

        if (!existingAttempt) {
          coinsAwarded = isCorrect ? 20 : 0;
          shopPointsAwarded = isCorrect ? 10 : 0;
          await tx`
            INSERT INTO sentence_reorder_attempts
              (student_id, question_id, response, is_correct, coins_awarded, shop_points_awarded)
            VALUES (${user.id}, ${questionId}, ${responseText}, ${isCorrect}, ${coinsAwarded}, ${shopPointsAwarded})
          `;
        } else if (!alreadySolvedBefore && isCorrect) {
          coinsAwarded = 20;
          shopPointsAwarded = 10;
          await tx`
            UPDATE sentence_reorder_attempts
            SET response = ${responseText},
                is_correct = TRUE,
                coins_awarded = 20,
                shop_points_awarded = 10
            WHERE student_id = ${user.id} AND question_id = ${questionId}
          `;
        } else if (!alreadySolvedBefore) {
          await tx`
            UPDATE sentence_reorder_attempts
            SET response = ${responseText}
            WHERE student_id = ${user.id} AND question_id = ${questionId}
          `;
        }

        if (coinsAwarded > 0) {
          walletBalance = await changeGameWallet(
            tx,
            user.id,
            coinsAwarded,
            `sentence_reorder:${questionId}`,
            "句子重組過關獎勵"
          );
        } else {
          walletBalance = await gameWalletBalance(tx, user.id);
        }
        if (shopPointsAwarded > 0) {
          await tx`
            INSERT INTO shop_wallet_rewards(student_id, source_key, points)
            VALUES (${user.id}, ${`sentence_reorder:${questionId}`}, ${shopPointsAwarded})
            ON CONFLICT DO NOTHING
          `;
        }

        const [solvedRow] = await tx<Array<{ count: string | number }>>`
          SELECT COUNT(*) AS count FROM sentence_reorder_attempts
          WHERE student_id = ${user.id} AND is_correct = TRUE
        `;
        const solvedCount = Number(solvedRow?.count ?? 0);
        if (isCorrect && !alreadySolvedBefore && solvedCount > 0 && solvedCount % 3 === 0) {
          await tx`
            INSERT INTO grid_reward_spin_credits(student_id, available_spins)
            VALUES (${user.id}, 1)
            ON CONFLICT (student_id) DO UPDATE
            SET available_spins = grid_reward_spin_credits.available_spins + 1
          `;
          wheelAwarded = true;
        }
        if (isCorrect && !alreadySolvedBefore && solvedCount > 0 && solvedCount % 10 === 0) {
          await tx`
            INSERT INTO shop_wallet_rewards(student_id, source_key, points)
            VALUES (${user.id}, ${`daily_mission:${solvedCount}`}, 20)
            ON CONFLICT DO NOTHING
          `;
        }

        const score = await studentScore(tx, user.id);
        const shopBal = await shopBalance(tx, user.id, score);
        const bd = await freeWheelBreakdown(tx, user.id);

        return {
          ok: true,
          is_correct: isCorrect,
          already_rewarded: alreadySolvedBefore,
          answer: normalizeReorderSentence(q.answer),
          explanation: q.explanation,
          coins_awarded: coinsAwarded,
          shop_points_awarded: shopPointsAwarded,
          wheel_awarded: wheelAwarded,
          wallet_balance: walletBalance,
          shop_balance: shopBal,
          free_wheel_remaining: bd.total,
          solved_count: solvedCount,
          next_wheel_remaining: 3 - (solvedCount % 3),
        };
      });
      return jsonResponse(submitRes);
    }

    // Student Game Question Bank Preferences (Mine Defusal & World Boss Raid)
    if (apiPath === "/api/game-prefs/question-source" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ target?: string; bank_id?: number | null; scope?: string }>(request);
      const target = String(body.target || "").trim();
      if (target !== "mine" && target !== "raid") {
        throw new ApiError(400, "無效的題庫偏好設定目標。");
      }
      const bankId =
        body.bank_id === null || body.bank_id === undefined ? null : Number(body.bank_id);
      if (bankId !== null && (!Number.isInteger(bankId) || bankId <= 0)) {
        throw new ApiError(400, "題庫編號無效。");
      }
      const scope = bankId === null ? "" : String(body.scope || "").trim();
      const db = requireDb();
      const saved = await db.begin(async (tx) => {
        await ensureWorldBossAndPrefsTables(tx);
        if (bankId !== null) {
          const [bank] = await tx<Array<{ id: number }>>`
            SELECT id FROM question_banks
            WHERE id = ${bankId} AND is_active = TRUE AND deleted_at IS NULL
          `;
          if (!bank) throw new ApiError(404, "找不到可用的題庫或該題庫已下架。");
        }
        await tx`
          INSERT INTO student_game_question_prefs(student_id)
          VALUES (${user.id}) ON CONFLICT (student_id) DO NOTHING
        `;
        if (target === "mine") {
          await tx`
            UPDATE student_game_question_prefs
            SET mine_bank_id = ${bankId}, mine_scope = ${scope}, updated_at = CURRENT_TIMESTAMP
            WHERE student_id = ${user.id}
          `;
        } else {
          await tx`
            UPDATE student_game_question_prefs
            SET raid_bank_id = ${bankId}, raid_scope = ${scope}, updated_at = CURRENT_TIMESTAMP
            WHERE student_id = ${user.id}
          `;
        }
        return getStudentQuestionPrefs(tx, user.id);
      });
      return jsonResponse({ ok: true, target, prefs: saved });
    }

    // Game-Only Shop Endpoints
    if (apiPath === "/api/shop/market" && method === "GET") {
      const user = requireStudent(request);
      const db = requireDb();
      const result = await db.begin(async (tx) => {
        await ensureShopMarketplaceTable(tx);
        const listings = await tx<Array<Record<string, unknown>>>`
          SELECT l.id, l.purchase_id, l.seller_id, l.product_key, l.ask_price, l.status,
                 l.created_at, l.resolved_at,
                 u.display_name AS seller_name
          FROM shop_market_listings l
          JOIN users u ON u.id = l.seller_id
          WHERE l.status = 'active'
          ORDER BY l.created_at DESC
          LIMIT 100
        `;
        const mine = await tx<Array<Record<string, unknown>>>`
          SELECT l.id, l.purchase_id, l.seller_id, l.product_key, l.ask_price, l.status,
                 l.created_at, l.resolved_at
          FROM shop_market_listings l
          WHERE l.seller_id = ${user.id}
            AND l.status IN ('active', 'sold', 'cancelled')
          ORDER BY l.created_at DESC
          LIMIT 50
        `;
        return {
          listings: listings.map((r) => ({ ...r, ask_price: Number(r.ask_price), id: Number(r.id), purchase_id: Number(r.purchase_id), seller_id: Number(r.seller_id) })),
          mine: mine.map((r) => ({ ...r, ask_price: Number(r.ask_price), id: Number(r.id), purchase_id: Number(r.purchase_id), seller_id: Number(r.seller_id) })),
        };
      });
      return jsonResponse(result);
    }

    if (apiPath === "/api/shop/market/list" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ purchase_id?: number; ask_price?: number }>(request);
      const purchaseId = Number(body.purchase_id);
      const askPrice = Math.floor(Number(body.ask_price));
      if (!Number.isInteger(purchaseId) || purchaseId <= 0) throw new ApiError(400, "請選擇要上架的背包道具。");
      if (!Number.isInteger(askPrice) || askPrice < 10 || askPrice > 10000) throw new ApiError(400, "售價需介於 10 至 10,000 商店積分。");
      const db = requireDb();
      const result = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        await ensureShopMarketplaceTable(tx);
        const [purchase] = await tx<Array<{ id: number; product_key: string; status: string }>>`
          SELECT id, product_key, status FROM shop_purchases
          WHERE id = ${purchaseId} AND student_id = ${user.id} AND status = 'inventory'
          FOR UPDATE
        `;
        if (!purchase) throw new ApiError(404, "只能上架目前持有的背包道具。");
        const catalog = await listGameShopProducts(tx);
        if (!catalog.some((p) => p.product_key === purchase.product_key && p.repeatable)) {
          throw new ApiError(400, "永久收藏品可展示但不能交易。");
        }
        const [existing] = await tx<Array<{ id: number }>>`
          SELECT id FROM shop_market_listings
          WHERE purchase_id = ${purchaseId} AND status = 'active'
          LIMIT 1
        `;
        if (existing) throw new ApiError(409, "此道具已在交易所上架。");
        const [listing] = await tx<Array<Record<string, unknown>>>`
          INSERT INTO shop_market_listings(purchase_id, seller_id, product_key, ask_price)
          VALUES (${purchaseId}, ${user.id}, ${purchase.product_key}, ${askPrice})
          RETURNING id, purchase_id, seller_id, product_key, ask_price, status, created_at
        `;
        return { listing: { ...listing, ask_price: Number(listing.ask_price), id: Number(listing.id) } };
      });
      return jsonResponse(result, 201);
    }

    if (apiPath === "/api/shop/market/cancel" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ listing_id?: number }>(request);
      const listingId = Number(body.listing_id);
      const db = requireDb();
      await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        await ensureShopMarketplaceTable(tx);
        const [listing] = await tx<Array<{ id: number }>>`
          SELECT id FROM shop_market_listings
          WHERE id = ${listingId} AND seller_id = ${user.id} AND status = 'active'
          FOR UPDATE
        `;
        if (!listing) throw new ApiError(404, "找不到可取消的上架紀錄。");
        await tx`
          UPDATE shop_market_listings
          SET status = 'cancelled', resolved_at = CURRENT_TIMESTAMP
          WHERE id = ${listingId}
        `;
      });
      return jsonResponse({ ok: true });
    }

    if (apiPath === "/api/shop/market/buy" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ listing_id?: number }>(request);
      const listingId = Number(body.listing_id);
      const db = requireDb();
      const result = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        await ensureShopMarketplaceTable(tx);
        const [listing] = await tx<Array<{ id: number; purchase_id: number; seller_id: number; product_key: string; ask_price: number }>>`
          SELECT id, purchase_id, seller_id, product_key, ask_price
          FROM shop_market_listings
          WHERE id = ${listingId} AND status = 'active'
          FOR UPDATE
        `;
        if (!listing) throw new ApiError(404, "商品已售出或已下架。");
        if (Number(listing.seller_id) === user.id) throw new ApiError(400, "不能購買自己上架的商品。");
        const [purchase] = await tx<Array<{ id: number }>>`
          SELECT id FROM shop_purchases
          WHERE id = ${listing.purchase_id} AND student_id = ${listing.seller_id} AND status = 'inventory'
          FOR UPDATE
        `;
        if (!purchase) throw new ApiError(409, "賣家的道具已不存在或已使用。");
        const score = await studentScore(tx, user.id);
        const balance = await shopBalance(tx, user.id, score);
        const price = Number(listing.ask_price);
        if (balance < price) throw new ApiError(400, `商店積分不足（需 ${price}，目前 ${balance}）。`);
        await tx`
          UPDATE shop_purchases
          SET student_id = ${user.id}, price_paid = ${price}, purchased_at = CURRENT_TIMESTAMP
          WHERE id = ${listing.purchase_id}
        `;
        await tx`
          INSERT INTO shop_wallet_rewards(student_id, source_key, points)
          VALUES (${listing.seller_id}, ${`market_sale:${listing.id}`}, ${price})
          ON CONFLICT DO NOTHING
        `;
        await tx`
          UPDATE shop_market_listings
          SET status = 'sold', resolved_at = CURRENT_TIMESTAMP
          WHERE id = ${listing.id}
        `;
        const nextScore = await studentScore(tx, user.id);
        const nextBalance = await shopBalance(tx, user.id, nextScore);
        return { ok: true, purchased_key: listing.product_key, shop_balance: nextBalance };
      });
      return jsonResponse(result);
    }

    if (apiPath === "/api/shop/purchases" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ product_key?: string }>(request);
      const productKey = String(body.product_key || "").trim();
      if (!productKey) throw new ApiError(400, "請指定要購買的商品。");
      const db = requireDb();
      const result = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        await ensureGameShopCatalog(tx);
        const catalog = await listGameShopProducts(tx);
        const product = catalog.find((p) => p.product_key === productKey);
        if (!product) {
          throw new ApiError(400, "此商品不存在或不屬於遊戲專用商店。");
        }
        const score = await studentScore(tx, user.id);
        const currentShopBal = await shopBalance(tx, user.id, score);
        if (currentShopBal < product.price) {
          throw new ApiError(400, `商店積分不足 ${product.price} 分（目前 ${currentShopBal} 分）。`);
        }
        if (!product.repeatable) {
          const [already] = await tx<Array<{ id: number }>>`
            SELECT id FROM shop_purchases
            WHERE student_id = ${user.id} AND product_key = ${productKey}
              AND status IN ('owned', 'inventory', 'active')
            LIMIT 1
          `;
          if (already) {
            throw new ApiError(409, "此永久商品已經擁有過，無法重複購買。");
          }
        }
        const initialStatus = product.repeatable ? "inventory" : "owned";
        const [inserted] = await tx<Array<Record<string, unknown>>>`
          INSERT INTO shop_purchases(student_id, product_key, price_paid, status)
          VALUES (${user.id}, ${productKey}, ${product.price}, ${initialStatus})
          RETURNING id, product_key, status, expires_at, purchased_at
        `;
        const nextShopBal = await shopBalance(tx, user.id, score);
        const purchases = await tx`
          SELECT id, product_key, status, expires_at, purchased_at
          FROM shop_purchases WHERE student_id = ${user.id}
            AND (status IN ('inventory', 'owned') OR (status = 'active' AND expires_at > CURRENT_TIMESTAMP))
          ORDER BY id
        `;
        return {
          purchase: inserted,
          shop_balance: nextShopBal,
          system_score: score,
          purchases,
        };
      });
      return jsonResponse(result, 201);
    }

    const shopSpinMatch = apiPath.match(/^\/api\/shop\/purchases\/(\d+)\/spin$/);
    if (shopSpinMatch && method === "POST") {
      const user = requireStudent(request);
      const purchaseId = Number(shopSpinMatch[1]);
      const db = requireDb();
      const result = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(${user.id})`;
        const [purchase] = await tx<Array<{ id: number }>>`
          SELECT id FROM shop_purchases
          WHERE id = ${purchaseId} AND student_id = ${user.id}
            AND product_key = 'wheel_spin' AND status = 'inventory'
          FOR UPDATE
        `;
        if (!purchase) throw new ApiError(404, "找不到可使用的商店轉盤次數券。");
        const points = pickRandomChoice([10, 20, 30, 40, 50]);
        await tx`
          UPDATE shop_purchases SET status = 'used', used_at = CURRENT_TIMESTAMP
          WHERE id = ${purchaseId}
        `;
        await tx`
          INSERT INTO shop_wallet_rewards(student_id, source_key, points)
          VALUES (${user.id}, ${`shop_wheel_purchase:${purchaseId}`}, ${points})
        `;
        const score = await studentScore(tx, user.id);
        const nextShopBal = await shopBalance(tx, user.id, score);
        const purchases = await tx`
          SELECT id, product_key, status, expires_at, purchased_at
          FROM shop_purchases WHERE student_id = ${user.id}
            AND (status IN ('inventory', 'owned') OR (status = 'active' AND expires_at > CURRENT_TIMESTAMP))
          ORDER BY id
        `;
        return { points_awarded: points, shop_balance: nextShopBal, system_score: score, purchases };
      });
      return jsonResponse(result);
    }

    // Co-op World Boss Raid endpoints (Daily 19:00 + Unlimited Summons)
    const resolveActionRaid = async (tx: TxSql, requestedRaidKey?: string | null) => {
      await tx`SELECT pg_advisory_xact_lock(${WORLD_BOSS_LOCK_KEY})`;
      const resolved = await resolveSelectedRaid(tx, requestedRaidKey);
      if (!resolved.raid) {
        throw new ApiError(400, "目前尚未有開啟中的暗夜魔王討伐戰，可等待 19:00 或使用召喚卷立即召喚！");
      }
      const [raid] = await tx<Array<WorldBossRaidRow>>`
        SELECT *, boss_date::text AS boss_date
        FROM world_boss_raids WHERE raid_key = ${resolved.raid.raid_key} FOR UPDATE
      `;
      if (!raid) throw new ApiError(404, "找不到指定的魔王討伐戰。");
      if (raid.status === "summoning") {
        const remainSec = Math.max(1, Math.ceil((new Date(raid.opens_at).getTime() - Date.now()) / 1000));
        throw new ApiError(400, `暗夜魔王正在降臨儀式倒數中（約 ${remainSec} 秒後正式開戰）！`);
      }
      if (raid.status === "defeated" || Number(raid.current_hp) <= 0) {
        throw new ApiError(409, "此場暗夜魔王已被全體勇者擊倒！");
      }
      if (raid.status !== "active") {
        throw new ApiError(400, "此場暗夜魔王討伐時段已結束，請等待 19:00 或使用召喚卷重新召喚。");
      }
      return raid;
    };

    if (apiPath === "/api/world-boss/state" && method === "GET") {
      const user = requireStudent(request);
      const raidKeyParam = url.searchParams.get("raid_key");
      const db = requireDb();
      const state = await db.begin(async (tx) => {
        await ensureWorldBossAndPrefsTables(tx);
        return buildWorldBossState(tx, user.id, { touchOnline: true, raidKey: raidKeyParam });
      });
      return jsonResponse(state);
    }

    if (apiPath === "/api/world-boss/summon" && method === "POST") {
      const user = requireStudent(request);
      const db = requireDb();
      const payload = await db.begin(async (tx) => {
        await ensureWorldBossAndPrefsTables(tx);
        await tx`SELECT pg_advisory_xact_lock(${WORLD_BOSS_LOCK_KEY})`;
        const [ticket] = await tx<Array<{ id: number }>>`
          SELECT id FROM shop_purchases
          WHERE student_id = ${user.id} AND product_key = 'world_boss_summon' AND status = 'inventory'
          ORDER BY id LIMIT 1 FOR UPDATE
        `;
        if (!ticket) {
          throw new ApiError(400, "你目前沒有「暗夜魔王無限時召喚卷」，請先至遊戲商店購買。");
        }
        await tx`
          UPDATE shop_purchases SET status = 'used', used_at = CURRENT_TIMESTAMP
          WHERE id = ${ticket.id}
        `;
        const win = getTaipeiWorldBossWindow();
        const [seqRow] = await tx<Array<{ seq: string | number }>>`
          SELECT nextval('world_boss_summon_seq') AS seq
        `;
        const summonSeq = Number(seqRow?.seq ?? 1);
        const raidKey = `summon:${summonSeq}`;
        const summonerName = user.display_name || user.username;
        const summonedBoss = getDailyBossProfile();
        const opensAt = new Date(Date.now() + WORLD_BOSS_SUMMON_WAIT_MS).toISOString();
        const endsAt = new Date(Date.now() + WORLD_BOSS_SUMMON_WAIT_MS + WORLD_BOSS_DURATION_MS).toISOString();
        await tx`
          INSERT INTO world_boss_raids(
            raid_key, boss_date, raid_kind, summon_seq, summoned_by_id, summoned_by_name,
            opens_at, ends_at, boss_name, max_hp, current_hp, status
          )
          VALUES (
            ${raidKey}, ${win.bossDate}, 'summoned', ${summonSeq}, ${user.id}, ${summonerName},
            ${opensAt}::timestamptz, ${endsAt}::timestamptz,
            ${summonedBoss.name}, ${WORLD_BOSS_MAX_HP}, ${WORLD_BOSS_MAX_HP}, 'summoning'
          )
        `;
        await tx`
          INSERT INTO world_boss_raid_players(raid_key, boss_date, student_id)
          VALUES (${raidKey}, ${win.bossDate}, ${user.id})
          ON CONFLICT (raid_key, student_id) DO NOTHING
        `;
        await tx`
          INSERT INTO world_boss_raid_logs(raid_key, student_id, display_name, action_kind, damage, lives_lost)
          VALUES (${raidKey}, ${user.id}, ${summonerName}, 'summon', 0, 0)
        `;
        const nextState = await buildWorldBossState(tx, user.id, { touchOnline: true, raidKey });
        const purchases = await tx`
          SELECT id, product_key, status, expires_at, purchased_at
          FROM shop_purchases WHERE student_id = ${user.id}
            AND (status IN ('inventory', 'owned') OR (status = 'active' AND expires_at > CURRENT_TIMESTAMP))
          ORDER BY id
        `;
        return { ...nextState, purchases };
      });
      return jsonResponse(payload, 201);
    }

    if (apiPath === "/api/world-boss/use-item" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ raid_key?: string; product_key?: string }>(request);
      const itemKey = String(body.product_key || "").trim();
      if (
        itemKey !== "world_boss_revive" &&
        itemKey !== "world_boss_max_dmg" &&
        itemKey !== "boss_combo_charge"
      ) {
        throw new ApiError(400, "無效的世界 Boss 道具類型。");
      }
      const db = requireDb();
      const payload = await db.begin(async (tx) => {
        await ensureWorldBossAndPrefsTables(tx);
        const raid = await resolveActionRaid(tx, body.raid_key);
        await tx`
          INSERT INTO world_boss_raid_players(raid_key, boss_date, student_id)
          VALUES (${raid.raid_key}, ${raid.boss_date}, ${user.id})
          ON CONFLICT (raid_key, student_id) DO NOTHING
        `;
        const [p] = await tx<Array<WorldBossRaidPlayerRow>>`
          SELECT *, boss_date::text AS boss_date FROM world_boss_raid_players
          WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id} FOR UPDATE
        `;
        if (!p || p.exited_early) {
          throw new ApiError(400, "你已提前退出此場討伐戰，無法再使用道具。");
        }
        const [inv] = await tx<Array<{ id: number }>>`
          SELECT id FROM shop_purchases
          WHERE student_id = ${user.id} AND product_key = ${itemKey} AND status = 'inventory'
          ORDER BY id LIMIT 1 FOR UPDATE
        `;
        if (!inv) {
          throw new ApiError(400, "背包中沒有此道具，請先至遊戲商店購買。");
        }

        let itemEffectText = "";
        if (itemKey === "world_boss_revive") {
          if (Number(p.lives_remaining) > 0 && p.shield_active) {
            throw new ApiError(400, "你目前已有免死金牌護盾保護中！");
          }
          const wasDead = Number(p.lives_remaining) <= 0;
          const nextLives = wasDead ? 5 : Number(p.lives_remaining);
          await tx`
            UPDATE world_boss_raid_players
            SET lives_remaining = ${nextLives}, shield_active = TRUE, last_active_at = CURRENT_TIMESTAMP
            WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id}
          `;
          await tx`
            INSERT INTO world_boss_raid_logs(raid_key, student_id, display_name, action_kind, damage, lives_lost)
            VALUES (${raid.raid_key}, ${user.id}, ${user.display_name || user.username},
                    ${wasDead ? "revive" : "shield_on"}, 0, 0)
          `;
          itemEffectText = wasDead ? "免死金牌發動！已復活至 5 條命並附加一次免死護盾。" : "已裝備免死金牌！可抵銷下一次答錯或魔王反擊扣命。";
        } else {
          if (itemKey === "boss_combo_charge") {
            if (Number(p.lives_remaining) <= 0) {
              throw new ApiError(400, "生命值已歸零，請先使用免死金牌復活！");
            }
            await tx`
              UPDATE world_boss_raid_players
              SET rage_charges = LEAST(3, rage_charges + 2), last_active_at = CURRENT_TIMESTAMP
              WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id}
            `;
            await tx`
              INSERT INTO world_boss_raid_logs(raid_key, student_id, display_name, action_kind, damage, lives_lost)
              VALUES (${raid.raid_key}, ${user.id}, ${user.display_name || user.username}, 'combo_charge', 0, 0)
            `;
            itemEffectText = "魔王連擊充能晶啟動！暴走能量立即 +2。";
          } else {
          if (Number(p.lives_remaining) <= 0) {
            throw new ApiError(400, "生命值已歸零，請先使用「免死金牌」復活！");
          }
          if (p.max_damage_active) {
            throw new ApiError(400, "最大傷害強化已處於待命中，下一次答對將造成滿額 50 HP 傷害！");
          }
          await tx`
            UPDATE world_boss_raid_players
            SET max_damage_active = TRUE, last_active_at = CURRENT_TIMESTAMP
            WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id}
          `;
          await tx`
            INSERT INTO world_boss_raid_logs(raid_key, student_id, display_name, action_kind, damage, lives_lost)
            VALUES (${raid.raid_key}, ${user.id}, ${user.display_name || user.username}, 'max_dmg_on', 0, 0)
          `;
          itemEffectText = "最大傷害強化已啟動！下一次答對魔王攻擊題必造成滿額 50 HP 傷害。";
          }
        }

        await tx`
          UPDATE shop_purchases SET status = 'used', used_at = CURRENT_TIMESTAMP
          WHERE id = ${inv.id}
        `;
        const nextState = await buildWorldBossState(tx, user.id, { touchOnline: true, raidKey: raid.raid_key });
        const purchases = await tx`
          SELECT id, product_key, status, expires_at, purchased_at
          FROM shop_purchases WHERE student_id = ${user.id}
            AND (status IN ('inventory', 'owned') OR (status = 'active' AND expires_at > CURRENT_TIMESTAMP))
          ORDER BY id
        `;
        return { ...nextState, purchases, item_effect_message: itemEffectText };
      });
      return jsonResponse(payload);
    }

    if (apiPath === "/api/world-boss/join" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ raid_key?: string }>(request);
      const db = requireDb();
      const state = await db.begin(async (tx) => {
        await ensureWorldBossAndPrefsTables(tx);
        const raid = await resolveActionRaid(tx, body.raid_key);
        await tx`
          INSERT INTO world_boss_raid_players(raid_key, boss_date, student_id)
          VALUES (${raid.raid_key}, ${raid.boss_date}, ${user.id})
          ON CONFLICT (raid_key, student_id) DO UPDATE
          SET last_active_at = CURRENT_TIMESTAMP
        `;
        return buildWorldBossState(tx, user.id, { touchOnline: true, raidKey: raid.raid_key });
      });
      return jsonResponse(state);
    }

    if (apiPath === "/api/world-boss/attack/start" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ raid_key?: string }>(request);
      const db = requireDb();
      const resPayload = await db.begin(async (tx) => {
        await ensureWorldBossAndPrefsTables(tx);
        const raid = await resolveActionRaid(tx, body.raid_key);
        await tx`
          INSERT INTO world_boss_raid_players(raid_key, boss_date, student_id)
          VALUES (${raid.raid_key}, ${raid.boss_date}, ${user.id})
          ON CONFLICT (raid_key, student_id) DO NOTHING
        `;
        const [p] = await tx<Array<WorldBossRaidPlayerRow>>`
          SELECT *, boss_date::text AS boss_date FROM world_boss_raid_players
          WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id} FOR UPDATE
        `;
        if (p.exited_early) throw new ApiError(400, "你已提前退出此場討伐並領取結算獎勵。");
        if (Number(p.lives_remaining) <= 0) {
          throw new ApiError(400, "本場 15 條生命已耗盡！若有免死金牌可使用道具復活 5 條命。");
        }

        const dueSlot = computeDueBossStrikeSlot(p.joined_at);
        if (p.pending_boss_counter) {
          return buildWorldBossState(tx, user.id, { touchOnline: true, raidKey: raid.raid_key });
        }
        if (dueSlot > Number(p.last_strike_slot) && !p.pending_attack_q) {
          const prefs = await getStudentQuestionPrefs(tx, user.id);
          const counterQ = await drawWorldBossQuestion(tx, prefs.raid_bank_id, prefs.raid_scope);
          const counterPayload = { ...counterQ, strike_slot: dueSlot, triggered_at: Date.now() };
          await tx`
            UPDATE world_boss_raid_players
            SET pending_boss_counter = ${tx.json(counterPayload as never)}, last_active_at = CURRENT_TIMESTAMP
            WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id}
          `;
          return buildWorldBossState(tx, user.id, { touchOnline: true, raidKey: raid.raid_key });
        }

        if (!p.pending_attack_q) {
          const prefs = await getStudentQuestionPrefs(tx, user.id);
          const q = await drawWorldBossQuestion(tx, prefs.raid_bank_id, prefs.raid_scope);
          const attackPayload = { ...q, started_at: Date.now() };
          await tx`
            UPDATE world_boss_raid_players
            SET pending_attack_q = ${tx.json(attackPayload as never)}, last_active_at = CURRENT_TIMESTAMP
            WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id}
          `;
        }
        return buildWorldBossState(tx, user.id, { touchOnline: true, raidKey: raid.raid_key });
      });
      return jsonResponse(resPayload);
    }

    if (apiPath === "/api/world-boss/attack/answer" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ raid_key?: string; response?: string; client_elapsed_ms?: number }>(request);
      const responseText = String(body.response || "").trim();
      if (!responseText || responseText.length > 2000) {
        throw new ApiError(400, "請先作答再送出攻擊！");
      }
      const db = requireDb();
      const resPayload = await db.begin(async (tx) => {
        await ensureWorldBossAndPrefsTables(tx);
        const raid = await resolveActionRaid(tx, body.raid_key);
        const [p] = await tx<Array<WorldBossRaidPlayerRow>>`
          SELECT *, boss_date::text AS boss_date FROM world_boss_raid_players
          WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id} FOR UPDATE
        `;
        if (!p || !p.pending_attack_q) throw new ApiError(400, "目前沒有進行中的攻擊題目。");
        const q = p.pending_attack_q;
        if (q.question_type !== "sentence_reorder" && !q.options.includes(responseText)) {
          throw new ApiError(400, "答案不在本題選項內。");
        }
        const serverElapsed = Math.max(400, Date.now() - Number(q.started_at || Date.now()));
        const clientElapsed = Number(body.client_elapsed_ms);
        const fairElapsedMs =
          Number.isFinite(clientElapsed) && clientElapsed >= 300
            ? Math.min(serverElapsed, Math.max(clientElapsed, serverElapsed - 2500))
            : serverElapsed;

        const isCorrect = isBattleOrMineResponseCorrect(q.question_type, responseText, q.answer);
        if (!isCorrect) {
          await recordGameWrongQuestion(tx, user.id, {
            source_game: "world_boss_attack",
            question_id: q.id ?? null,
            question_type: q.question_type || "choice",
            category: q.category || "暗夜魔王攻擊",
            difficulty: q.difficulty || "中級",
            prompt: q.prompt,
            options: q.options || [],
            last_response: responseText,
            correct_answer: q.answer,
            explanation: q.explanation || "",
          });
        }
        let damage = 0;
        let livesLost = 0;
        let maxDamageUsed = false;
        let shieldBlocked = false;
        let nextShieldActive = Boolean(p.shield_active);
        let nextMaxDmgActive = Boolean(p.max_damage_active);
        const previousCombo = Number(p.combo_streak || 0);
        const nextCombo = isCorrect ? previousCombo + 1 : 0;
        const bestCombo = Math.max(Number(p.best_combo || 0), nextCombo);
        let rageCharges = Number(p.rage_charges || 0);
        const rageBonus = isCorrect ? Math.min(15, Math.max(0, nextCombo - 1) * 3) : 0;
        if (isCorrect && nextCombo > 0 && nextCombo % 5 === 0) {
          rageCharges = Math.min(3, rageCharges + 1);
        }
        let rageBonusApplied = rageBonus;
        if (isCorrect && rageCharges > 0) {
          rageBonusApplied = Math.max(rageBonusApplied, 15);
          rageCharges -= 1;
        }

        if (isCorrect) {
          maxDamageUsed = Boolean(p.max_damage_active);
          damage = maxDamageUsed
            ? 50
            : Math.max(1, Math.min(50, Math.round(50 - ((fairElapsedMs - 1000) / 19000) * 49)));
          if (!maxDamageUsed) {
            damage = Math.max(1, Math.min(50, damage + rageBonusApplied));
          }
          if (maxDamageUsed) nextMaxDmgActive = false;
          const newHp = Math.max(0, Number(raid.current_hp) - damage);
          const defeated = newHp === 0;
          await tx`
            UPDATE world_boss_raids
            SET current_hp = ${newHp},
                status = ${defeated ? "defeated" : "active"},
                defeated_at = CASE WHEN ${defeated} THEN CURRENT_TIMESTAMP ELSE defeated_at END
            WHERE raid_key = ${raid.raid_key}
          `;
          await tx`
            INSERT INTO world_boss_raid_logs(raid_key, student_id, display_name, action_kind, damage, lives_lost)
            VALUES (${raid.raid_key}, ${user.id}, ${user.display_name || user.username},
                    ${defeated ? "defeat" : maxDamageUsed ? "max_hit" : "hit"}, ${damage}, 0)
          `;
        } else if (p.shield_active) {
          livesLost = 0;
          shieldBlocked = true;
          nextShieldActive = false;
          await tx`
            INSERT INTO world_boss_raid_logs(raid_key, student_id, display_name, action_kind, damage, lives_lost)
            VALUES (${raid.raid_key}, ${user.id}, ${user.display_name || user.username}, 'shield_block', 0, 0)
          `;
        } else {
          livesLost = 1;
          await tx`
            INSERT INTO world_boss_raid_logs(raid_key, student_id, display_name, action_kind, damage, lives_lost)
            VALUES (${raid.raid_key}, ${user.id}, ${user.display_name || user.username}, 'miss', 0, 1)
          `;
        }

        const nextLives = Math.max(0, Number(p.lives_remaining) - livesLost);
        await tx`
          UPDATE world_boss_raid_players
          SET damage_dealt = damage_dealt + ${damage},
              questions_answered = questions_answered + 1,
              correct_count = correct_count + ${isCorrect ? 1 : 0},
              lives_remaining = ${nextLives},
              shield_active = ${nextShieldActive},
              max_damage_active = ${nextMaxDmgActive},
              combo_streak = ${nextCombo},
              best_combo = ${bestCombo},
              rage_charges = ${rageCharges},
              pending_attack_q = NULL,
              last_active_at = CURRENT_TIMESTAMP
          WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id}
        `;

        const [raidAfter] = await tx<Array<{ status: string }>>`
          SELECT status FROM world_boss_raids WHERE raid_key = ${raid.raid_key}
        `;
        const dueSlot = computeDueBossStrikeSlot(p.joined_at);
        if (
          raidAfter?.status === "active" &&
          nextLives > 0 &&
          !p.pending_boss_counter &&
          dueSlot > Number(p.last_strike_slot)
        ) {
          const prefs = await getStudentQuestionPrefs(tx, user.id);
          const counterQ = await drawWorldBossQuestion(tx, prefs.raid_bank_id, prefs.raid_scope);
          const counterPayload = { ...counterQ, strike_slot: dueSlot, triggered_at: Date.now() };
          await tx`
            UPDATE world_boss_raid_players
            SET pending_boss_counter = ${tx.json(counterPayload as never)}
            WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id}
          `;
        }

        const nextState = await buildWorldBossState(tx, user.id, { touchOnline: true, raidKey: raid.raid_key });
        const nextHpRatio = Math.max(0, (Number(raid.current_hp) - damage) / Math.max(1, Number(raid.max_hp)));
        const phase = nextHpRatio <= 0.33 ? "rage" : nextHpRatio <= 0.66 ? "warning" : "stable";
        return {
          ...nextState,
          last_outcome: {
            kind: "attack",
            is_correct: isCorrect,
            damage,
            lives_lost: livesLost,
            max_damage_used: maxDamageUsed,
            shield_blocked: shieldBlocked,
            elapsed_ms: Math.round(fairElapsedMs),
            correct_answer: q.answer,
            explanation: q.explanation || "",
            combo_streak: nextCombo,
            best_combo: bestCombo,
            rage_charges: rageCharges,
            rage_bonus: rageBonusApplied,
            phase,
          },
        };
      });
      return jsonResponse(resPayload);
    }

    if (apiPath === "/api/world-boss/counter/answer" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ raid_key?: string; response?: string }>(request);
      const responseText = String(body.response || "").trim();
      if (!responseText || responseText.length > 2000) {
        throw new ApiError(400, "請回答怪獸攻擊題以閃避傷害！");
      }
      const db = requireDb();
      const resPayload = await db.begin(async (tx) => {
        await ensureWorldBossAndPrefsTables(tx);
        const raid = await resolveActionRaid(tx, body.raid_key);
        const [p] = await tx<Array<WorldBossRaidPlayerRow>>`
          SELECT *, boss_date::text AS boss_date FROM world_boss_raid_players
          WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id} FOR UPDATE
        `;
        if (!p || !p.pending_boss_counter) {
          throw new ApiError(400, "目前沒有進行中的怪獸攻擊題。");
        }
        const cq = p.pending_boss_counter;
        if (cq.question_type !== "sentence_reorder" && !cq.options.includes(responseText)) {
          throw new ApiError(400, "答案不在本題選項內。");
        }
        const dodged = isBattleOrMineResponseCorrect(cq.question_type, responseText, cq.answer);
        if (!dodged) {
          await recordGameWrongQuestion(tx, user.id, {
            source_game: "world_boss_counter",
            question_id: cq.id ?? null,
            question_type: cq.question_type || "choice",
            category: cq.category || "暗夜魔王反擊",
            difficulty: cq.difficulty || "中級",
            prompt: cq.prompt,
            options: cq.options || [],
            last_response: responseText,
            correct_answer: cq.answer,
            explanation: cq.explanation || "",
          });
        }
        let livesLost = 0;
        let shieldBlocked = false;
        let nextShieldActive = Boolean(p.shield_active);
        const nextCombo = dodged ? Number(p.combo_streak || 0) + 1 : 0;
        const bestCombo = Math.max(Number(p.best_combo || 0), nextCombo);
        let rageCharges = Number(p.rage_charges || 0);
        if (dodged && nextCombo > 0 && nextCombo % 5 === 0) {
          rageCharges = Math.min(3, rageCharges + 1);
        }
        if (!dodged) {
          if (p.shield_active) {
            livesLost = 0;
            shieldBlocked = true;
            nextShieldActive = false;
          } else {
            livesLost = crypto.randomInt(1, 4);
          }
        }
        const nextLives = Math.max(0, Number(p.lives_remaining) - livesLost);
        await tx`
          UPDATE world_boss_raid_players
          SET lives_remaining = ${nextLives},
              shield_active = ${nextShieldActive},
              dodged_count = dodged_count + ${dodged ? 1 : 0},
              boss_hits_taken = boss_hits_taken + ${dodged || shieldBlocked ? 0 : 1},
              combo_streak = ${nextCombo},
              best_combo = ${bestCombo},
              rage_charges = ${rageCharges},
              last_strike_slot = GREATEST(last_strike_slot, ${Number(cq.strike_slot || 1)}),
              pending_boss_counter = NULL,
              last_active_at = CURRENT_TIMESTAMP
          WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id}
        `;
        await tx`
          INSERT INTO world_boss_raid_logs(raid_key, student_id, display_name, action_kind, damage, lives_lost)
          VALUES (${raid.raid_key}, ${user.id}, ${user.display_name || user.username},
                  ${dodged ? "dodge" : shieldBlocked ? "shield_block" : "boss_strike"}, 0, ${livesLost})
        `;
        const nextState = await buildWorldBossState(tx, user.id, { touchOnline: true, raidKey: raid.raid_key });
        return {
          ...nextState,
          last_outcome: {
            kind: "counter",
            dodged,
            lives_lost: livesLost,
            shield_blocked: shieldBlocked,
            correct_answer: cq.answer,
            explanation: cq.explanation || "",
            combo_streak: nextCombo,
            best_combo: bestCombo,
            rage_charges: rageCharges,
          },
        };
      });
      return jsonResponse(resPayload);
    }

    if (apiPath === "/api/world-boss/exit" && method === "POST") {
      const user = requireStudent(request);
      const body = await readJsonBody<{ raid_key?: string }>(request);
      const db = requireDb();
      const resPayload = await db.begin(async (tx) => {
        await ensureWorldBossAndPrefsTables(tx);
        await tx`SELECT pg_advisory_xact_lock(${WORLD_BOSS_LOCK_KEY})`;
        const resolved = await resolveSelectedRaid(tx, body.raid_key);
        const raid = resolved.raid;
        if (!raid) throw new ApiError(400, "找不到對應的暗夜魔王討伐戰。");
        const [p] = await tx<Array<WorldBossRaidPlayerRow>>`
          SELECT *, boss_date::text AS boss_date FROM world_boss_raid_players
          WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id} FOR UPDATE
        `;
        if (!p) throw new ApiError(400, "你尚未加入本場魔王討伐戰。");
        if (p.settled) return buildWorldBossState(tx, user.id, { touchOnline: false, raidKey: raid.raid_key });
        if (raid.status === "defeated") {
          await settleWorldBossPlayer(tx, raid, user.id, p, "victory");
        } else {
          await tx`
            UPDATE world_boss_raid_players
            SET exited_early = TRUE, pending_attack_q = NULL, pending_boss_counter = NULL
            WHERE raid_key = ${raid.raid_key} AND student_id = ${user.id}
          `;
          await settleWorldBossPlayer(tx, raid, user.id, p, "partial");
        }
        return buildWorldBossState(tx, user.id, { touchOnline: false, raidKey: raid.raid_key });
      });
      return jsonResponse(resPayload);
    }

    // Unified Game Wrong Questions Notebook (/api/mistakes*)
    if (apiPath === "/api/mistakes" && method === "GET") {
      const user = requireStudent(request);
      const db = requireDb();
      const payload = await db.begin(async (tx) => {
        await ensureGameWrongQuestionsTable(tx);
        const rows = await tx<
          Array<{
            id: number;
            source_game: string;
            question_id: number | null;
            question_type: string;
            category: string;
            difficulty: string;
            prompt: string;
            options: string[];
            last_response: string;
            correct_answer: string;
            explanation: string;
            wrong_count: number;
            review_correct_count: number;
            reviewed_correct: boolean;
            last_wrong_at: string;
            last_reviewed_at: string | null;
          }>
        >`
          SELECT id, source_game, question_id, question_type, category, difficulty,
                 prompt, options, last_response, correct_answer, explanation,
                 wrong_count, review_correct_count, reviewed_correct,
                 last_wrong_at, last_reviewed_at
          FROM game_wrong_questions
          WHERE student_id = ${user.id}
          ORDER BY reviewed_correct ASC, last_wrong_at DESC, id DESC
          LIMIT 300
        `;
        const pendingCount = rows.filter((r) => !r.reviewed_correct).length;
        return {
          items: rows.map((r) => ({
            ...r,
            id: Number(r.id),
            question_id: r.question_id !== null && r.question_id !== undefined ? Number(r.question_id) : null,
            options: Array.isArray(r.options) ? r.options : [],
            wrong_count: Number(r.wrong_count || 1),
            review_correct_count: Number(r.review_correct_count || 0),
            reviewed_correct: Boolean(r.reviewed_correct),
          })),
          summary: {
            total_count: rows.length,
            pending_count: pendingCount,
            reviewed_count: rows.length - pendingCount,
          },
        };
      });
      return jsonResponse(payload);
    }

    const mistakeReviewMatch = apiPath.match(/^\/api\/mistakes\/(\d+)\/review$/);
    if (mistakeReviewMatch && method === "POST") {
      const user = requireStudent(request);
      const mistakeId = Number(mistakeReviewMatch[1]);
      const body = await readJsonBody<{ response?: string }>(request);
      const responseText = String(body.response || "").trim();
      if (!responseText || responseText.length > 2000) {
        throw new ApiError(400, "請先作答再送出訂正！");
      }
      const db = requireDb();
      const result = await db.begin(async (tx) => {
        await ensureGameWrongQuestionsTable(tx);
        const [item] = await tx<
          Array<{
            id: number;
            source_game: string;
            question_id: number | null;
            question_type: string;
            category: string;
            difficulty: string;
            prompt: string;
            options: string[];
            last_response: string;
            correct_answer: string;
            explanation: string;
            wrong_count: number;
            review_correct_count: number;
            reviewed_correct: boolean;
            last_wrong_at: string;
            last_reviewed_at: string | null;
          }>
        >`
          SELECT id, source_game, question_id, question_type, category, difficulty,
                 prompt, options, last_response, correct_answer, explanation,
                 wrong_count, review_correct_count, reviewed_correct,
                 last_wrong_at, last_reviewed_at
          FROM game_wrong_questions
          WHERE id = ${mistakeId} AND student_id = ${user.id}
          FOR UPDATE
        `;
        if (!item) throw new ApiError(404, "找不到該筆遊戲錯題。");
        const isCorrect = isBattleOrMineResponseCorrect(
          item.question_type || "choice",
          responseText,
          item.correct_answer
        );
        let rewardGamePoints = 0;
        let rewardShopPoints = 0;
        if (isCorrect && !item.reviewed_correct) {
          rewardGamePoints = 10;
          rewardShopPoints = 5;
          await changeGameWallet(
            tx,
            user.id,
            rewardGamePoints,
            `mistake_review:${mistakeId}`,
            "錯題訂正完成獎勵"
          );
          await tx`
            INSERT INTO shop_wallet_rewards(student_id, source_key, points)
            VALUES (${user.id}, ${`mistake_review:${mistakeId}`}, ${rewardShopPoints})
            ON CONFLICT DO NOTHING
          `;
        }
        const [updated] = isCorrect
          ? await tx<Array<typeof item>>`
              UPDATE game_wrong_questions
              SET reviewed_correct = TRUE,
                  review_correct_count = review_correct_count + 1,
                  last_reviewed_at = CURRENT_TIMESTAMP
              WHERE id = ${mistakeId}
              RETURNING id, source_game, question_id, question_type, category, difficulty,
                        prompt, options, last_response, correct_answer, explanation,
                        wrong_count, review_correct_count, reviewed_correct,
                        last_wrong_at, last_reviewed_at
            `
          : await tx<Array<typeof item>>`
              UPDATE game_wrong_questions
              SET reviewed_correct = FALSE,
                  last_response = ${responseText},
                  wrong_count = wrong_count + 1,
                  last_wrong_at = CURRENT_TIMESTAMP
              WHERE id = ${mistakeId}
              RETURNING id, source_game, question_id, question_type, category, difficulty,
                        prompt, options, last_response, correct_answer, explanation,
                        wrong_count, review_correct_count, reviewed_correct,
                        last_wrong_at, last_reviewed_at
            `;
        const [pendingRow] = await tx<Array<{ count: string | number }>>`
          SELECT COUNT(*) AS count FROM game_wrong_questions
          WHERE student_id = ${user.id} AND reviewed_correct = FALSE
        `;
        return {
          is_correct: isCorrect,
          correct_answer: item.correct_answer,
          explanation: item.explanation || "",
          reward_game_points: rewardGamePoints,
          reward_shop_points: rewardShopPoints,
          wrong_questions_count: Number(pendingRow?.count ?? 0),
          item: {
            ...updated,
            id: Number(updated.id),
            question_id: updated.question_id !== null && updated.question_id !== undefined ? Number(updated.question_id) : null,
            options: Array.isArray(updated.options) ? updated.options : [],
            wrong_count: Number(updated.wrong_count || 1),
            review_correct_count: Number(updated.review_correct_count || 0),
            reviewed_correct: Boolean(updated.reviewed_correct),
          },
        };
      });
      return jsonResponse(result);
    }

    const mistakeDeleteMatch = apiPath.match(/^\/api\/mistakes\/(\d+)$/);
    if (mistakeDeleteMatch && method === "DELETE") {
      const user = requireStudent(request);
      const mistakeId = Number(mistakeDeleteMatch[1]);
      const db = requireDb();
      const result = await db.begin(async (tx) => {
        await ensureGameWrongQuestionsTable(tx);
        await tx`
          DELETE FROM game_wrong_questions WHERE id = ${mistakeId} AND student_id = ${user.id}
        `;
        const [pendingRow] = await tx<Array<{ count: string | number }>>`
          SELECT COUNT(*) AS count FROM game_wrong_questions
          WHERE student_id = ${user.id} AND reviewed_correct = FALSE
        `;
        return { ok: true, wrong_questions_count: Number(pendingRow?.count ?? 0) };
      });
      return jsonResponse(result);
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
