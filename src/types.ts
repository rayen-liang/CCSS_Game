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

export type GameTab = "home" | "battle" | "grid" | "city" | "reorder" | "worldboss" | "shop" | "mistakes" | "wheel" | "ranking" | "unlocks";

export interface GameWrongQuestionItem {
  id: number;
  source_game:
    | "battle_pvp"
    | "battle_boss"
    | "word_city_mine"
    | "sentence_reorder"
    | "world_boss_attack"
    | "world_boss_counter";
  question_id: number | null;
  question_type: "choice" | "sentence_reorder";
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
}

export interface GameWrongQuestionsPayload {
  items: GameWrongQuestionItem[];
  summary: {
    total_count: number;
    pending_count: number;
    reviewed_count: number;
  };
}

export interface ShopProductItem {
  product_key: string;
  name: string;
  price: number;
  duration_label: string;
  category: "world_boss" | "battle" | "grid" | "city" | "wheel" | "collection";
  icon: string;
  repeatable: boolean;
  theme_id: number | null;
  background_color: string | null;
  text_color: string | null;
}

export interface WorldBossRaidSummary {
  raid_key: string;
  raid_kind: "daily" | "summoned";
  summoned_by_name: string;
  boss_date: string;
  boss_name: string;
  max_hp: number;
  current_hp: number;
  status: string;
  opens_at: string;
  ends_at: string;
}

export interface WorldBossBootstrapSummary {
  boss_name: string;
  boss_image: string;
  daily_is_open: boolean;
  daily_phase: "upcoming" | "open" | "closed";
  ms_until_daily_open: number;
  ms_until_daily_close: number;
  next_daily_open_at: string;
  spotlight_raid: {
    raid_key: string;
    raid_kind: "daily" | "summoned";
    summoned_by_name: string;
    boss_name: string;
    max_hp: number;
    current_hp: number;
    status: string;
    opens_at: string;
    ends_at: string;
  } | null;
}

export interface QuestionBankOption {
  id: number;
  name: string;
  question_count: number;
  scopes: Array<{ name: string; question_count: number }>;
}

export interface QuestionSourcePref {
  bank_id: number | null;
  scope: string;
}

export interface WorldBossSanitizedQuestion {
  id: number;
  question_type: "choice" | "sentence_reorder";
  prompt: string;
  options: string[];
  category: string;
  difficulty: string;
}

export interface WorldBossStatePayload {
  raid_key: string;
  raid_kind: "daily" | "summoned";
  summoned_by_name: string;
  boss_date: string;
  boss_name: string;
  boss_image: string;
  is_open: boolean;
  is_summoning: boolean;
  daily_is_open: boolean;
  force_open: boolean;
  phase: "upcoming" | "summoning" | "open" | "closed" | "defeated";
  ms_until_open: number;
  ms_until_close: number;
  ms_until_daily_open: number;
  next_open_at: string;
  window_ends_at: string;
  next_daily_open_at: string;
  server_now_ms?: number;
  available_raids: WorldBossRaidSummary[];
  event: {
    boss_date: string;
    boss_name: string;
    max_hp: number;
    current_hp: number;
    status: string;
    defeated_at: string | null;
  };
  participant: {
    lives_remaining: number;
    max_lives: number;
    damage_dealt: number;
    combo_streak?: number;
    best_combo?: number;
    rage_charges?: number;
    questions_answered: number;
    correct_count: number;
    dodged_count: number;
    boss_hits_taken: number;
    shield_active: boolean;
    max_damage_active: boolean;
    exited_early: boolean;
    settled: boolean;
    reward_points: number;
    reward_badge_spins: number;
    reward_normal_spins: number;
    pending_attack_q: WorldBossSanitizedQuestion | null;
    pending_boss_counter: WorldBossSanitizedQuestion | null;
    next_strike_in_ms: number;
  } | null;
  online_players: Array<{
    student_id: number;
    display_name: string;
    damage_dealt: number;
    lives_remaining: number;
    shield_active?: boolean;
    max_damage_active?: boolean;
    is_online: boolean;
    system_score: number;
  }>;
  recent_logs: Array<{
    id: number;
    student_id: number;
    display_name: string;
    action_kind: string;
    damage: number;
    lives_lost: number;
    created_at: string;
  }>;
  latest_settlement?: {
    raid_key?: string;
    boss_date: string;
    points: number;
    badge_spins: number;
    normal_spins: number;
    mode: "victory" | "partial";
  } | null;
  last_outcome?: {
    kind: "attack" | "counter";
    is_correct?: boolean;
    dodged?: boolean;
    damage?: number;
    lives_lost?: number;
    max_damage_used?: boolean;
    shield_blocked?: boolean;
    elapsed_ms?: number;
    combo_streak?: number;
    best_combo?: number;
    rage_charges?: number;
    rage_bonus?: number;
    phase?: "stable" | "warning" | "rage";
    correct_answer?: string;
    explanation?: string;
  };
  purchases?: ShopPurchaseItem[];
  item_effect_message?: string;
}

export interface ReorderQuestionItem {
  id: number;
  prompt: string;
  tokens: string[];
  category: string;
  difficulty: string;
  bank_name: string;
  already_solved: boolean;
}

export interface ReorderQuestionsPayload {
  questions: ReorderQuestionItem[];
  stats: {
    total_published: number;
    solved_count: number;
    total_coins_earned: number;
    total_shop_points_earned: number;
    next_wheel_remaining: number;
  };
}

export interface ReorderSubmitResult {
  ok: boolean;
  is_correct: boolean;
  already_rewarded: boolean;
  answer: string;
  explanation: string;
  coins_awarded: number;
  shop_points_awarded: number;
  wheel_awarded: boolean;
  wallet_balance: number;
  shop_balance: number;
  free_wheel_remaining: number;
  solved_count: number;
  next_wheel_remaining: number;
}

export interface BattleBossProfile {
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

export interface BattleSummary {
  id: number;
  mode: "en_to_zh" | "zh_to_en" | "question_bank";
  status: "waiting" | "active" | "completed" | "cancelled";
  host_id: number;
  guest_id: number | null;
  created_at: string;
  host_name: string;
  guest_name: string | null;
  is_boss?: boolean;
  boss_id?: string | null;
}

export interface OpenBattleRoom {
  id: number;
  mode: "en_to_zh" | "zh_to_en" | "question_bank";
  host_id: number;
  created_at: string;
  host_name: string;
}

export interface BattleAnswerEntry {
  student_id: number;
  response: string;
  is_correct: boolean;
  elapsed_ms: number;
  pass_card_used: boolean;
}

export interface BossRoundReveal {
  question_index: number;
  prompt: string;
  correct_answer: string;
  own_answer: BattleAnswerEntry;
  opponent_answer: BattleAnswerEntry;
  round_winner: "me" | "opponent" | "tie";
}

export interface PvPBattleQuestion {
  question_type?: "choice" | "sentence_reorder";
  prompt: string;
  options: string[];
  category?: string;
  difficulty?: string;
}

export interface PvpPlayerStats {
  correct_count: number;
  total_questions: number;
  accuracy_pct: number;
  total_ms: number;
  avg_ms: number;
  round_wins: number;
}

export interface PvpBreakdownRow {
  question_index: number;
  prompt: string;
  correct_answer: string | null;
  my_response: string;
  my_correct: boolean;
  my_elapsed_ms: number;
  my_pass_used: boolean;
  opp_response?: string | null;
  opp_correct?: boolean | null;
  opp_elapsed_ms?: number | null;
  opp_pass_used?: boolean;
  round_winner?: "me" | "opponent" | "tie" | null;
}

export interface BattleRoomState {
  id: number;
  mode: "en_to_zh" | "zh_to_en" | "question_bank";
  status: "waiting" | "active" | "completed" | "cancelled";
  current_question: number;
  question: PvPBattleQuestion | null;
  questions?: PvPBattleQuestion[];
  own_answer: BattleAnswerEntry | null;
  opponent_answer: BattleAnswerEntry | null;
  own_submitted?: boolean;
  opponent_answered_count?: number;
  remaining_ms: number;
  round_timeout_ms?: number;
  reveal_remaining_ms?: number;
  phase: "question" | "waiting" | "reveal" | "calculating" | "completed";
  correct_answer: string | null;
  reveal_until: string | null;
  host_id: number;
  guest_id: number | null;
  winner_id: number | null;
  host_name: string;
  guest_name: string | null;
  my_reward: {
    game_points: number;
    system_points: number;
    shop_points?: number;
    free_wheel_awarded: boolean;
  } | null;
  my_round_wins: number;
  opponent_round_wins: number;
  my_stats?: PvpPlayerStats | null;
  opponent_stats?: PvpPlayerStats | null;
  breakdown?: PvpBreakdownRow[];
  is_boss?: boolean;
  boss_id?: string | null;
  boss_profile?: BattleBossProfile | null;
  last_round_reveal?: BossRoundReveal | null;
}

export interface ShopPurchaseItem {
  id: number;
  product_key: string;
  status: string;
  expires_at?: string | null;
  purchased_at?: string;
}

export interface GridTheme {
  id: number;
  name: string;
  description?: string;
  background_color: string;
  text_color: string;
  price: number;
}

export interface GridCellData {
  cell_index: number;
  display_name: string;
  student_id: number;
  filled_by_rainbow: boolean;
  background_color?: string | null;
  text_color?: string | null;
}

export interface GridBoard {
  id: number;
  round_number: number;
  completed_lines: number;
  cells: GridCellData[];
}

export interface WordCityTile {
  x: number;
  y: number;
  owner_id: number | null;
  hp: number;
  mine_barrier: boolean;
  color: string;
  display_name: string | null;
}

export interface WordCityMineChallenge {
  id: number;
  mine_positions: Array<[number, number]>;
  questions: Array<{
    id: number;
    question_type?: "choice" | "sentence_reorder";
    prompt: string;
    options: string[];
  }>;
}

export interface FreeWheelBreakdown {
  battle: number;
  grid_and_boss: number;
  streak: number;
  world_boss_badge?: number;
  world_boss_normal?: number;
}

export interface AnimalBadgeInfo {
  badge_key: string;
  badge_value: number;
  title: string;
  caption: string;
  icon: string;
  earned_at?: string;
}

export interface WheelSpinRecord {
  id?: number;
  wheel_type: string;
  wheel_mode?: string;
  points_spent: number;
  shop_points_spent: number;
  points_awarded: number;
  badge_key: string | null;
  created_at?: string;
  score?: number;
  system_score?: number;
  shop_balance?: number;
  free_wheel_count?: number;
  free_wheel_breakdown?: FreeWheelBreakdown;
  question_banks?: QuestionBankOption[];
  mine_question_pref?: QuestionSourcePref;
  raid_question_pref?: QuestionSourcePref;
  animal_badge?: AnimalBadgeInfo | null;
}

export interface GameBootstrapData {
  wallet_balance: number;
  system_score: number;
  shop_balance: number;
  wrong_questions_count?: number;
  daily_question_count?: number;
  learning_streak?: number;
  daily_chest_claimed?: boolean;
  reward_map_step?: number;
  reward_map_claimed?: number[];
  achievements?: Array<{ id: string; name: string; icon: string; progress: number; target: number; unlocked: boolean }>;
  leaderboard?: Array<{ student_id: number; display_name: string; score: number; rank: number }>;
  free_wheel_count: number;
  free_wheel_breakdown?: FreeWheelBreakdown;
  question_banks?: QuestionBankOption[];
  mine_question_pref?: QuestionSourcePref;
  raid_question_pref?: QuestionSourcePref;
  owned_animal_badges?: string[];
  recent_spins?: WheelSpinRecord[];
  battles: BattleSummary[];
  open_battles: OpenBattleRoom[];
  bosses?: BattleBossProfile[];
  active_boss_battle?: BattleRoomState | null;
  themes: GridTheme[];
  purchases: ShopPurchaseItem[];
  shop_products?: ShopProductItem[];
  world_boss_summary?: WorldBossBootstrapSummary | null;
  boards: GridBoard[];
  grid_used_today: number;
  grid_reward_spins: number;
  city: {
    tiles: WordCityTile[];
    settings: {
      enabled: boolean;
      teleport_cost: number;
      max_multiplier: number;
      max_affected_tiles: number;
      bomb_range: number;
    };
    player: { color: string } | null;
    spawned_tiles?: Array<[number, number]>;
    mine_challenges: WordCityMineChallenge[];
  };
}

export interface GameRankingEntry {
  student_id: number;
  display_name: string;
  score: number;
  rank: number;
  detail?: string;
}

export interface GameRankingPayload {
  category: "overall" | "battle" | "boss" | "reorder" | "city";
  period: "all" | "week" | "today";
  entries: GameRankingEntry[];
  my_entry: GameRankingEntry | null;
}
