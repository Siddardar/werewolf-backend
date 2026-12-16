import { RoomData } from "../types/game";

export function processDayActions(room: RoomData) {
  // Count alive players to determine majority threshold
  const alivePlayerCount = room.players.filter(p => p.isAlive).length;
  const majorityThreshold = Math.floor(alivePlayerCount / 2) + 1; // More than half

  // Count votes for each player. Only alive players can vote, which is
  // checked when the vote is submitted. A null vote is a skipped vote.
  const voteCounts: Map<string, number> = new Map();
  for (const targetId of Object.values(room.actions)) {
    if (targetId) {
      voteCounts.set(targetId, (voteCounts.get(targetId) || 0) + 1);
    }
  }

  // A strict majority means at most one player can reach the threshold
  for (const [playerId, votes] of voteCounts) {
    if (votes >= majorityThreshold) {
      const player = room.players.find(p => p.id === playerId);
      if (player) {
        player.isAlive = false;
        console.log(`Day ${room.dayCount}: ${player.name} was eliminated by majority vote (${votes}/${alivePlayerCount} votes, needed ${majorityThreshold})`);
      }
    }
  }

  // Clear votes for the next phase
  room.actions = {};
}
