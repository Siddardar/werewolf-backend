import { RoomData, Role, Winner } from "../types/game";

export function checkGameOver(room: RoomData): Winner | null {
    let aliveWerewolves = 0;
    let aliveNonWerewolves = 0;

    for (const player of room.players) {
        if (player.isAlive) {
            if (player.role === Role.WEREWOLF) {
                aliveWerewolves++;
            } else {
                aliveNonWerewolves++;
            }
        }
    }

    // Villagers win: All werewolves are eliminated
    if (aliveWerewolves === 0) {
        return 'villagers';
    }

    // Werewolves win: Number of werewolves >= number of non-werewolves
    if (aliveWerewolves >= aliveNonWerewolves) {
        return 'werewolves';
    }

    return null;
}
