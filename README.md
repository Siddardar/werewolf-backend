# Werewolf backend

The game API for the werewolf PWA, running as a Cloudflare Worker. Each room is
a Durable Object that stores its own state, so the server never needs to stay
awake between requests.

Clients poll the API over HTTP. There are no WebSockets, so a phone that locks
its screen catches up on its next request.

## API

| Method and path | Description |
|---|---|
| `POST /rooms` | Creates a room. Body: `{ userName, gameSettings }`. |
| `POST /rooms/:code/join` | Joins a room in the lobby. Body: `{ userName }`. |
| `GET /rooms/:code` | Returns the room as the calling player sees it. |
| `POST /rooms/:code/start` | Starts the game. Host only. |
| `POST /rooms/:code/action` | Votes during the day or acts at night. Body: `{ targetId }`. |
| `POST /rooms/:code/leave` | Leaves the lobby. |

`create` and `join` return a `token`. Send it in an
`Authorization: Bearer <token>` header on every other request.

Phases end at `phaseEndsAt`. The room moves to the next phase on the first
request after that time, so no timer runs on the server.

## Run locally

```bash
npm install
npm run dev
```

The API runs at `http://localhost:8787`. By default, it accepts requests from
`http://localhost:3000`. To allow other origins locally, create a `.dev.vars`
file:

```bash
CLIENT_URL="http://localhost:3000,http://192.168.1.20:3000"
```

## Deploy

1. In `wrangler.jsonc`, add your Netlify URL to `CLIENT_URL`, separated by a
   comma. For example: `"http://localhost:3000,https://your-site.netlify.app"`.
1. Deploy the Worker:

   ```bash
   npx wrangler login
   npm run deploy
   ```

1. In Netlify, set the `NEXT_PUBLIC_SERVER` environment variable to the Worker
   URL that the deploy prints, then redeploy the site.

After you change `wrangler.jsonc`, run `npx wrangler types` to update
`worker-configuration.d.ts`.
