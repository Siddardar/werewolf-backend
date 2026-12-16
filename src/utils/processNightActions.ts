import { RoomData, Role } from "../types/game";

export function processNightActions(room: RoomData) {
  const werewolfVotes: Map<string, number> = new Map();
  const protectedIds = new Set<string>();

  for (const player of room.players) {
    if (!player.isAlive) continue;

    if (player.role === Role.WEREWOLF) {
      // A pick the werewolf never confirmed still counts
      const targetId = room.actions[player.id] ?? room.picks[player.id];
      if (targetId) {
        werewolfVotes.set(targetId, (werewolfVotes.get(targetId) || 0) + 1);
      }
    } else if (player.role === Role.DOCTOR) {
      const targetId = room.actions[player.id];
      if (targetId) {
        protectedIds.add(targetId);
      }
    }
  }

  // Werewolves share one kill: the most-voted target, ties broken at random
  const maxVotes = Math.max(0, ...werewolfVotes.values());
  const candidates = [...werewolfVotes].filter(([, votes]) => votes === maxVotes).map(([id]) => id);
  const victimId = candidates[Math.floor(Math.random() * candidates.length)];

  const victim = room.players.find(p => p.id === victimId);
  if (victim && victim.isAlive) {
    if (protectedIds.has(victim.id)) {
      console.log(`Doctor saves ${victim.id}`);
    } else {
      victim.isAlive = false;
      console.log(`Werewolves kill ${victim.id}`);
    }
  }

  // Clear actions, picks, and seer results for the next phase
  room.actions = {};
  room.picks = {};
  room.players.forEach(p => delete p.seerResult);
}
