export enum Role {
  VILLAGER = 'villager',
  WEREWOLF = 'werewolf',
  SEER = 'seer',
  DOCTOR = 'doctor',
  WITCH = 'witch',
  DRUNK = 'drunk',

  WAITING = 'waiting' // Used for players who are not assigned a role yet
}

export type RoleCount = Partial<Record<Role, number>>;

export enum GameState {
  WAITING = 'waiting',
  IN_PROGRESS = 'in_progress',
  FINISHED = 'finished'
}

export enum GamePhase {
  LOBBY = 'lobby',
  NIGHT = 'night',
  DAY = 'day',
  GAME_OVER = 'game_over'
}

export type Winner = 'villagers' | 'werewolves';

export interface GameSettings {
  roles: RoleCount;
  dayTime: number; // in seconds
  nightTime: number; // in seconds
}

export interface SeerResult {
  targetId: string;
  isWerewolf: boolean;
}

export interface Player {
  id: string; // userName
  name: string;
  token: string; // secret that identifies this player's device
  role: Role;
  isAlive: boolean;
  seerResult?: SeerResult; // cleared at the end of each night
}

// Everything the Durable Object stores for one room
export interface RoomData {
  roomCode: string;
  hostId: string;
  settings: GameSettings;
  gameState: GameState;
  currentPhase: GamePhase;
  dayCount: number;
  phaseEndsAt: number | null; // epoch ms
  players: Player[]; // join order
  actions: Record<string, string | null>; // playerId -> targetPlayerId (null: no target), current phase only
  picks: Record<string, string>; // werewolfId -> targetPlayerId the pack can see, before confirming
  winner: Winner | null;
  lastActivity: number; // epoch ms
}

// What one player is allowed to see, returned by every endpoint
export interface PlayerView {
  id: string;
  name: string;
  isAlive: boolean;
  isHost: boolean;
  role?: Role; // only for yourself, fellow werewolves, or after the game ends
}

// A fellow werewolf's choice, shown to the rest of the pack at night
export interface PackMember {
  id: string;
  name: string;
  targetId: string | null;
  confirmed: boolean;
}

export interface RoomView {
  roomCode: string;
  gameState: GameState;
  currentPhase: GamePhase;
  dayCount: number;
  phaseEndsAt: number | null;
  serverTime: number;
  settings: GameSettings;
  winner: Winner | null;
  players: PlayerView[];
  you: PlayerView & {
    role: Role;
    hasActed: boolean;
    actionTarget: string | null;
    pick: string | null; // werewolves: your current pick, before confirming
    pack: PackMember[] | null; // werewolves at night: the rest of the pack
    seerResult: SeerResult | null;
  };
}
