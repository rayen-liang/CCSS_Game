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

export type GameTab = "battle" | "grid" | "city";

export interface BattleSummary {
  id: number;
  mode: "en_to_zh" | "zh_to_en" | "question_bank";
  status: "waiting" | "active" | "completed" | "cancelled";
  host_id: number;
  guest_id: number | null;
  created_at: string;
  host_name: string;
  guest_name: string | null;
}

export interface OpenBattleRoom {
  id: number;
  mode: "en_to_zh" | "zh_to_en" | "question_bank";
  host_id: number;
  created_at: string;
  host_name: string;
}

export interface BattleRoomState {
  id: number;
  mode: "en_to_zh" | "zh_to_en" | "question_bank";
  status: "waiting" | "active" | "completed" | "cancelled";
  current_question: number;
  question: {
    prompt: string;
    options: string[];
    category?: string;
    difficulty?: string;
  } | null;
  own_answer: {
    student_id: number;
    response: string;
    is_correct: boolean;
    elapsed_ms: number;
    pass_card_used: boolean;
  } | null;
  opponent_answer: {
    student_id: number;
    response: string;
    is_correct: boolean;
    elapsed_ms: number;
    pass_card_used: boolean;
  } | null;
  remaining_ms: number;
  phase: "question" | "waiting" | "reveal";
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
    free_wheel_awarded: boolean;
  } | null;
  my_round_wins: number;
  opponent_round_wins: number;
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

export interface GameBootstrapData {
  wallet_balance: number;
  system_score: number;
  shop_balance: number;
  free_wheel_count: number;
  battles: BattleSummary[];
  open_battles: OpenBattleRoom[];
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
    mine_challenges: WordCityMineChallenge[];
  };
}
