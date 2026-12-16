import { generateRoomCode } from './utils/roomCode';
import { HttpError, json } from './http';

export { Room } from './game/Room';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    let response: Response;
    try {
      response = await route(request, env);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      response = json({ error: error.message }, error.status);
    }

    const headers = new Headers(response.headers);
    cors.forEach((value, key) => headers.set(key, value));
    return new Response(response.body, { status: response.status, headers });
  }
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env): Promise<Response> {
  const [resource, roomCode] = new URL(request.url).pathname.split('/').filter(Boolean);

  // Basic health check endpoint
  if (resource === 'health') {
    return json({ status: 'ok', message: 'Werewolf game server is running' });
  }

  if (resource !== 'rooms') {
    throw new HttpError(404, 'Not found');
  }

  // POST /rooms creates a room under a fresh code, retrying on collisions
  if (!roomCode && request.method === 'POST') {
    const body = await request.text();
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateRoomCode();
      const response = await roomStub(env, code).fetch(`https://room/rooms/${code}/create`, { method: 'POST', body });
      if (response.status !== 409) return response;
    }
    throw new HttpError(503, 'Could not create a room, try again');
  }

  // Everything else goes to that room's Durable Object
  if (!roomCode || !/^[A-Z0-9]{6}$/.test(roomCode)) {
    throw new HttpError(404, 'Room not found');
  }
  return roomStub(env, roomCode).fetch(request);
}

function roomStub(env: Env, roomCode: string) {
  return env.ROOMS.get(env.ROOMS.idFromName(roomCode));
}

function corsHeaders(request: Request, env: Env): Headers {
  const headers = new Headers({ Vary: 'Origin' });
  const origin = request.headers.get('Origin');
  const allowed = env.CLIENT_URL.split(',').map(url => url.trim());

  if (origin && (allowed.includes(origin) || allowed.includes('*'))) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    headers.set('Access-Control-Max-Age', '86400');
  }
  return headers;
}
