import { RoomData, Role } from "../types/game";

export function processNightActions(room: RoomData) {
  const werewolfVotes: Map<string, number> = new Map();
  const protectedIds = new Set<string>();

  for (const [actorId, targetId] of Object.entries(room.actions)) {
    const actor = room.players.find(p => p.id === actorId);
    if (actor?.role === Role.WEREWOLF) {
      werewolfVotes.set(targetId, (werewolfVotes.get(targetId) || 0) + 1);
    } else if (actor?.role === Role.DOCTOR) {
      protectedIds.add(targetId);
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

  // Clear actions and seer results for the next phase
  room.actions = {};
  room.players.forEach(p => delete p.seerResult);
}
