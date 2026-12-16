import { DurableObject } from 'cloudflare:workers';
import { GameState, GamePhase, GameSettings, Player, Role, RoomData, RoomView } from '../types/game';
import { HttpError, json, readJson } from '../http';

import { assignRoles } from '../utils/assignRoles';
import { processNightActions } from '../utils/processNightActions';
import { processDayActions } from '../utils/processDayActions';
import { checkGameOver } from '../utils/checkGameOver';

const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // delete rooms after 6 idle hours
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 20;
const MAX_NAME_LENGTH = 20;
const MIN_PHASE_SECONDS = 10;
const EARLY_END_MS = 5000; // a phase ends this soon after everyone has acted
const NIGHT_ROLES = [Role.WEREWOLF, Role.DOCTOR, Role.SEER];
const MAX_PHASE_SECONDS = 60 * 60;

// One Durable Object per room. Cloudflare runs requests to the same object
// one at a time, so there are no races between players.
export class Room extends DurableObject<Env> {
  private room: RoomData | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.room = await ctx.storage.get<RoomData>('room');
      if (this.room) {
        this.room.picks ??= {}; // rooms saved before picks existed
      }
    });
  }

  // Routes: /rooms/:code/create, /rooms/:code (state), /rooms/:code/join,
  // /rooms/:code/start, /rooms/:code/pick, /rooms/:code/action, /rooms/:code/leave
  async fetch(request: Request): Promise<Response> {
    const [, roomCode, action = ''] = new URL(request.url).pathname.split('/').filter(Boolean);
    const route = `${request.method} ${action}`;

    try {
      if (route === 'POST create') {
        return await this.createRoom(roomCode, await readJson(request));
      }

      const room = this.room;
      if (!room) {
        throw new HttpError(404, 'Room not found');
      }

      // Catch up on any phases that ended since the last request
      const now = Date.now();
      if (this.advanceIfDue(room, now)) {
        await this.save(room);
      }

      if (route === 'POST join') {
        return await this.joinRoom(room, await readJson(request));
      }

      const player = this.authenticate(room, request);

      switch (route) {
        case 'GET ':
          break;
        case 'POST start':
          this.startGame(room, player, now);
          break;
        case 'POST pick':
          this.pickTarget(room, player, (await readJson(request)).targetId);
          break;
        case 'POST action':
          this.submitAction(room, player, (await readJson(request)).targetId, now);
          break;
        case 'POST leave':
          return await this.leaveRoom(room, player);
        default:
          throw new HttpError(404, 'Not found');
      }

      if (route !== 'GET ') {
        await this.save(room);
      }
      return json(this.view(room, player));

    } catch (error) {
      if (error instanceof HttpError) {
        return json({ error: error.message }, error.status);
      }
      throw error;
    }
  }

  // Deletes the room once it has been idle for ROOM_TTL_MS
  async alarm() {
    const room = this.room;
    if (room && Date.now() - room.lastActivity < ROOM_TTL_MS) {
      await this.ctx.storage.setAlarm(room.lastActivity + ROOM_TTL_MS);
      return;
    }
    this.room = undefined;
    await this.ctx.storage.deleteAll();
  }

  private async createRoom(roomCode: string, data: { userName: unknown, gameSettings: unknown }) {
    if (this.room) {
      throw new HttpError(409, 'Room code already in use');
    }

    const player = newPlayer(parseName(data.userName));
    const room: RoomData = {
      roomCode,
      hostId: player.id,
      settings: parseSettings(data.gameSettings),
      gameState: GameState.WAITING,
      currentPhase: GamePhase.LOBBY,
      dayCount: 0,
      phaseEndsAt: null,
      players: [player],
      actions: {},
      picks: {},
      winner: null,
      lastActivity: Date.now()
    };

    await this.save(room);
    console.log(`Room ${roomCode} created by ${player.name}`);
    return json({ token: player.token, room: this.view(room, player) }, 201);
  }

  private async joinRoom(room: RoomData, data: { userName: unknown }) {
    const userName = parseName(data.userName);

    if (room.gameState !== GameState.WAITING) {
      throw new HttpError(409, 'Game has already started');
    }
    if (room.players.some(p => p.id.toLowerCase() === userName.toLowerCase())) {
      throw new HttpError(409, 'That name is already taken in this room');
    }
    if (room.players.length >= MAX_PLAYERS) {
      throw new HttpError(409, 'Room is full');
    }

    const player = newPlayer(userName);
    room.players.push(player);

    await this.save(room);
    console.log(`${userName} joined room ${room.roomCode}`);
    return json({ token: player.token, room: this.view(room, player) }, 201);
  }

  private async leaveRoom(room: RoomData, player: Player) {
    if (room.gameState === GameState.IN_PROGRESS) {
      throw new HttpError(409, 'You cannot leave a game in progress');
    }

    room.players = room.players.filter(p => p.id !== player.id);

    if (room.players.length === 0) {
      this.room = undefined;
      await this.ctx.storage.deleteAll();
      console.log(`Room ${room.roomCode} deleted - no players remaining`);
    } else {
      // Hand the room to the next player who joined
      if (room.hostId === player.id) {
        room.hostId = room.players[0].id;
      }
      await this.save(room);
    }

    return new Response(null, { status: 204 });
  }

  private startGame(room: RoomData, player: Player, now: number) {
    if (room.gameState !== GameState.WAITING) {
      throw new HttpError(409, 'Game is already in progress');
    }
    if (player.id !== room.hostId) {
      throw new HttpError(403, 'Only the host can start the game');
    }
    if (room.players.length < MIN_PLAYERS) {
      throw new HttpError(409, `You need at least ${MIN_PLAYERS} players to start`);
    }

    const roleAssignments = assignRoles(room.players, room.settings.roles);
    room.players.forEach((p) => {
      p.role = roleAssignments.get(p.id) || Role.VILLAGER;
    });

    room.gameState = GameState.IN_PROGRESS;
    room.currentPhase = GamePhase.NIGHT;
    room.dayCount = 1;
    room.phaseEndsAt = now + room.settings.nightTime * 1000;

    console.log(`Game started in room ${room.roomCode}`);
  }

  // Werewolves share their choice with the pack before confirming, and can
  // change it until they do. null clears the pick.
  private pickTarget(room: RoomData, player: Player, targetId: unknown) {
    if (room.gameState !== GameState.IN_PROGRESS || room.currentPhase !== GamePhase.NIGHT) {
      throw new HttpError(409, 'Werewolves can only pick at night');
    }
    if (player.role !== Role.WEREWOLF || !player.isAlive) {
      throw new HttpError(403, 'Only living werewolves can pick a target');
    }
    if (player.id in room.actions) {
      throw new HttpError(409, 'You already confirmed your choice');
    }

    if (targetId === null) {
      delete room.picks[player.id];
      return;
    }

    const target = room.players.find(p => p.id === targetId && p.isAlive);
    if (!target || target.role === Role.WEREWOLF) {
      throw new HttpError(400, 'Choose a living player who is not a werewolf');
    }
    room.picks[player.id] = target.id;
  }

  // targetId is null when a player skips the day vote, or confirms a night
  // with no ability. Everyone presses something at night, so the screen
  // doesn't reveal who has a role.
  private submitAction(room: RoomData, player: Player, targetId: unknown, now: number) {
    if (room.gameState !== GameState.IN_PROGRESS) {
      throw new HttpError(409, 'The game is not in progress');
    }
    if (!player.isAlive) {
      throw new HttpError(403, 'Eliminated players cannot act');
    }
    if (player.id in room.actions) {
      throw new HttpError(409, 'You already acted this phase');
    }

    const isNight = room.currentPhase === GamePhase.NIGHT;
    const hasNightAction = NIGHT_ROLES.includes(player.role);

    if (targetId === null) {
      if (isNight && hasNightAction) {
        throw new HttpError(400, 'Choose a player');
      }
    } else {
      if (isNight && !hasNightAction) {
        throw new HttpError(403, 'Your role has no night action');
      }

      const target = room.players.find(p => p.id === targetId && p.isAlive);
      if (!target) {
        throw new HttpError(400, 'Choose a player who is still alive');
      }

      if (!isNight) {
        if (target.id === player.id) {
          throw new HttpError(400, 'You cannot vote for yourself');
        }
      } else if (player.role === Role.WEREWOLF && target.role === Role.WEREWOLF) {
        throw new HttpError(400, 'Werewolves cannot target each other');
      } else if (player.role === Role.SEER) {
        if (target.id === player.id) {
          throw new HttpError(400, 'You cannot investigate yourself');
        }
        player.seerResult = { targetId: target.id, isWerewolf: target.role === Role.WEREWOLF };
      }
    }

    room.actions[player.id] = (targetId as string | null);
    if (isNight && player.role === Role.WEREWOLF) {
      room.picks[player.id] = targetId as string;
    }
    console.log(`${player.id} targeted ${targetId ?? 'nobody'} in room ${room.roomCode}`);

    // Once everyone alive has acted, cut the phase short
    const everyoneActed = room.players.every(p => !p.isAlive || p.id in room.actions);
    if (everyoneActed && room.phaseEndsAt !== null) {
      room.phaseEndsAt = Math.min(room.phaseEndsAt, now + EARLY_END_MS);
    }
  }

  // Runs every phase transition whose deadline has passed. Each new deadline
  // follows on from the previous one, so a room nobody checked on still ends
  // up in the right phase.
  private advanceIfDue(room: RoomData, now: number): boolean {
    let advanced = false;
    while (room.gameState === GameState.IN_PROGRESS && room.phaseEndsAt !== null && now >= room.phaseEndsAt) {
      this.transitionPhase(room);
      advanced = true;
    }
    return advanced;
  }

  private transitionPhase(room: RoomData) {
    if (room.currentPhase === GamePhase.DAY) {
      processDayActions(room);
    } else {
      processNightActions(room);
    }

    const winner = checkGameOver(room);
    if (winner) {
      room.gameState = GameState.FINISHED;
      room.currentPhase = GamePhase.GAME_OVER;
      room.phaseEndsAt = null;
      room.winner = winner;
      console.log(`Game over in room ${room.roomCode}: ${winner} win`);
      return;
    }

    if (room.currentPhase === GamePhase.NIGHT) {
      room.currentPhase = GamePhase.DAY;
      room.phaseEndsAt! += room.settings.dayTime * 1000;
    } else {
      room.currentPhase = GamePhase.NIGHT;
      room.dayCount++;
      room.phaseEndsAt! += room.settings.nightTime * 1000;
    }

    console.log(`Phase changed to ${room.currentPhase} in room ${room.roomCode}, Day ${room.dayCount}`);
  }

  private authenticate(room: RoomData, request: Request): Player {
    const token = request.headers.get('Authorization')?.replace(/^Bearer /, '');
    const player = token ? room.players.find(p => p.token === token) : undefined;
    if (!player) {
      throw new HttpError(401, 'You are not in this room');
    }
    return player;
  }

  private async save(room: RoomData) {
    room.lastActivity = Date.now();
    this.room = room;
    await this.ctx.storage.put('room', room);
    await this.ctx.storage.setAlarm(room.lastActivity + ROOM_TTL_MS);
  }

  // Builds what one player is allowed to see. Roles stay hidden except your
  // own, your fellow werewolves, and everyone's once the game ends.
  private view(room: RoomData, player: Player): RoomView {
    const gameOver = room.gameState === GameState.FINISHED;
    const isWerewolf = player.role === Role.WEREWOLF;

    const players = room.players.map(p => {
      const showRole = gameOver || p.id === player.id || (isWerewolf && p.role === Role.WEREWOLF);
      return {
        id: p.id,
        name: p.name,
        isAlive: p.isAlive,
        isHost: p.id === room.hostId,
        ...(showRole ? { role: p.role } : {})
      };
    });

    return {
      roomCode: room.roomCode,
      gameState: room.gameState,
      currentPhase: room.currentPhase,
      dayCount: room.dayCount,
      phaseEndsAt: room.phaseEndsAt,
      serverTime: Date.now(),
      settings: room.settings,
      winner: room.winner,
      players,
      you: {
        id: player.id,
        name: player.name,
        isAlive: player.isAlive,
        isHost: player.id === room.hostId,
        role: player.role,
        hasActed: player.id in room.actions,
        actionTarget: room.actions[player.id] ?? null,
        pick: room.picks[player.id] ?? null,
        pack: isWerewolf && room.currentPhase === GamePhase.NIGHT
          ? room.players
            .filter(p => p.role === Role.WEREWOLF && p.isAlive && p.id !== player.id)
            .map(p => ({ id: p.id, name: p.name, targetId: room.picks[p.id] ?? null, confirmed: p.id in room.actions }))
          : null,
        seerResult: player.seerResult ?? null
      }
    };
  }
}

function newPlayer(userName: string): Player {
  return {
    id: userName,
    name: userName,
    token: crypto.randomUUID(),
    role: Role.WAITING, // Initially waiting for role assignment
    isAlive: true
  };
}

function parseName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > MAX_NAME_LENGTH) {
    throw new HttpError(400, `Name must be 1 to ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

function parseSettings(value: any): GameSettings {
  const dayTime = Number(value?.dayTime);
  const nightTime = Number(value?.nightTime);
  for (const seconds of [dayTime, nightTime]) {
    if (!Number.isInteger(seconds) || seconds < MIN_PHASE_SECONDS || seconds > MAX_PHASE_SECONDS) {
      throw new HttpError(400, `Phase times must be between ${MIN_PHASE_SECONDS} seconds and ${MAX_PHASE_SECONDS / 60} minutes`);
    }
  }

  const roles: GameSettings['roles'] = {};
  const validRoles = Object.values(Role).filter(r => r !== Role.WAITING) as string[];
  for (const [role, count] of Object.entries(value?.roles ?? {})) {
    if (!validRoles.includes(role) || !Number.isInteger(count) || (count as number) < 0 || (count as number) > MAX_PLAYERS) {
      throw new HttpError(400, `Invalid role count for ${role}`);
    }
    roles[role as Role] = count as number;
  }
  if (!roles[Role.WEREWOLF]) {
    throw new HttpError(400, 'The game needs at least one werewolf');
  }

  return { roles, dayTime, nightTime };
}
