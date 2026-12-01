# Pinbot

Pinbot is a Discord bot that re-shares messages when they are pinned, which was a Slack feature that was removed in November 2016. It also provides some additional commands around pins, such as the _random_ pin.

## Commands

Mention the bot or type `@Pinbot` followed by one of the following commands. The typed `@Pinbot` alias is case-insensitive and works even when the bot has a different display name:

- `r`, `random` — sends a random pin
- `ri`, `randomimage` — sends a random image pin
- `pc`, `pincount`, `count` — replies with the pin count for the current channel
- `t`, `today` — sends a pin from this date in history
- `b`, `battle` — puts two random pins head to head
- `battle finish` — immediately resolves the current battle using its current votes
- `battle cancel` — closes the current battle without changing wins or losses
- `detective`, `pin detective` — guess the year of an archived pin
- `pinsweeper` — start a shared 5×5 game and uncover the safe squares
- `help` — lists all commands and aliases

## Pin Archive

Pinbot loads older numbered channels into memory in the background on startup. The highest-numbered channel loads when a command needs it and refreshes on the first request after four hours. The archive is rebuilt on each restart.

## Pin Battles

Start a battle with `@Pinbot battle`. Pinbot presents two distinct random pins and adds 🅰️ and 🅱️ reactions. Each human participant has one vote and can change it by reacting to the other option. A battle ends as soon as three unique people have voted, or after five minutes. The result showcases the winning pin. Timed-out ties are recorded as draws; Pinbot's joke tiebreak choice does not change either pin's totals.

Battle state, votes, and pin win/loss totals live in memory and reset when Pinbot restarts.

## Pin Detective

Start a round with `@Pinbot detective` and guess which year an archived pin is from. The game message shows who has guessed, and each player's guess stays private until the round ends. After three players have guessed or five minutes have passed, Pinbot replies in the channel with the answer, each player's guess and whether it was correct, and a link to the original pin.

## Pinsweeper

Start a shared board with `@Pinbot pinsweeper`. The board shows who took the last turn. When the players clear all safe squares, uncover a pin, or run out of time after 30 minutes, Pinbot replies in the channel with the outcome and each player's successful turn count. A move that reveals several squares counts as one successful turn.

## Development

### Requirements

- [Ruby](https://www.ruby-lang.org/) installed
- [Discord application](https://discord.com/developers/applications) with [Privileged Gateway Intents]() enabled
    - These can be enabled on the Bot page, i.e. https://discord.com/developers/applications/:applicationId/bot. This is the same page that the Bot token can be generated or reset.

```sh
bundle install
BOT_TOKEN=FOO.123_bar ruby src/pinbot.rb
```

Set `PINBOT_DEBUG_MENTIONS=true` and restart to log all received messages and up to 500 characters of content. Disable after debugging.
