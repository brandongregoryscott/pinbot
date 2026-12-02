# Pinbot

Pinbot is a Discord bot that re-shares messages when they are pinned, which was a Slack feature that was removed in November 2016. It also provides some additional commands around pins, such as the _random_ pin.

## Commands

Mention the bot or type `@Pinbot` followed by one of the following commands. The typed `@Pinbot` alias is case-insensitive and works even when the bot has a different display name:

- `r`, `random` — sends a random pin
- `ri`, `randomimage` — sends a random image pin
- `search <phrase>` — sends the best pin match and reports how many pins matched. Use `search(3) <phrase>` to show three matches, or specify any count from 1 to 10. Exact phrases rank ahead of matches with a one-letter typo, with newer pins first within each group.
- `pc`, `pincount`, `count` — replies with the pin count for the current channel
- `t`, `today` — sends a pin from this date in history
- `b`, `battle` — puts two random pins head to head
- `battle finish` — immediately resolves the current battle using its current votes
- `battle cancel` — closes the current battle without changing wins or losses
- `detective`, `pin detective` — guess the year of an archived pin
- `pinsweeper` — start a shared 5×5 game and uncover the safe squares
- `help` — lists all commands and aliases

## Pin Archive

Pinbot loads older numbered channels into memory in the background on startup. The highest-numbered channel loads when a command needs it and refreshes on the first request after four hours. The cache is rebuilt on each restart.

## Pin Battles

Start a battle with `@Pinbot battle`. Pinbot presents two distinct random pins and adds 🅰️ and 🅱️ reactions. Each human participant has one vote and can change it by reacting to the other option. A battle ends as soon as three unique people have voted, or after five minutes. The result showcases the winning pin. Timed-out ties are recorded as draws; Pinbot's joke tiebreak choice does not change either pin's totals.

Battle state, votes, and pin win/loss totals live in memory and reset when Pinbot restarts.

## Pin Detective

Start a round with `@Pinbot detective` and guess which year an archived pin is from. The game message shows who has guessed, and each player's guess stays private until the round ends. After three players have guessed or five minutes have passed, Pinbot replies in the channel with the answer, each player's guess and whether it was correct, and a link to the original pin.

## Pinsweeper

Start a shared board with `@Pinbot pinsweeper`. The board shows who took the last turn. When the players clear all safe squares, uncover a pin, or run out of time after 30 minutes, Pinbot replies in the channel with the outcome and each player's successful turn count. A move that reveals several squares counts as one successful turn.

## Development

Use Node.js 26.x and a [Discord application](https://discord.com/developers/applications) with the **Message Content Intent** enabled on its Bot page.

Copy `.env.sample` to `.env` and set `BOT_TOKEN`, then run:

```sh
npm ci
npm run build
npm start
```

For Docker, use the same `.env` file and run `docker compose up --build`.

Run `npm run typecheck`, `npm run lint`, and `npm run format` to check a change. Run `npm run format:fix` to apply Prettier. The ESLint and Prettier configs are copied from the shared `eslint-config` repository so the project also works from a standalone checkout.

Set `PINBOT_DEBUG_MENTIONS=true` and restart to log all received messages and up to 500 characters of content. Disable after debugging.
