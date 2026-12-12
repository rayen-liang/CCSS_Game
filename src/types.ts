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

export type GameTab = "battle" | "grid" | "city" | "wheel";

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
    prompt: string;
    options: string[];
  }>;
}

export interface FreeWheelBreakdown {
  battle: number;
  grid_and_boss: number;
  streak: number;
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
  animal_badge?: AnimalBadgeInfo | null;
}

export interface GameBootstrapData {
  wallet_balance: number;
  system_score: number;
  shop_balance: number;
  free_wheel_count: number;
  free_wheel_breakdown?: FreeWheelBreakdown;
  owned_animal_badges?: string[];
  recent_spins?: WheelSpinRecord[];
  battles: BattleSummary[];
  open_battles: OpenBattleRoom[];
  bosses?: BattleBossProfile[];
  active_boss_battle?: BattleRoomState | null;
  themes: GridTheme[];
  purchases: ShopPurchaseItem[];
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
