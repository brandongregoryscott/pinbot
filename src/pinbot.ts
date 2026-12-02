import type { ButtonInteraction, Message, PartialMessage } from "discord.js";
import { Client, Events, GatewayIntentBits, Partials } from "discord.js";
import { BattleAction, PinBattles } from "./pin-battles.js";
import { PinCache, readPins } from "./pin-cache.js";
import { DETECTIVE_BUTTON, PinDetective } from "./pin-detective.js";
import { pinEmbed, PinSearch } from "./pins.js";
import { PINSWEEPER_BUTTON, Pinsweeper } from "./pinsweeper.js";
import { log, reportError } from "./utils.js";

const HELP_MESSAGE = [
    "Mention me with one of the following commands:",
    "• `r`, `random` — send a random pin",
    "• `ri`, `randomimage` — send a random image pin",
    "• `search <phrase>`, `search(3) <phrase>` — find one or several matching pins",
    "• `pc`, `pincount`, `count` — count pins in this channel",
    "• `t`, `today` — send a pin from this date in history",
    "• `b`, `battle` — put two random pins head to head",
    "• `battle finish` — finish the current battle now",
    "• `battle cancel` — cancel the current battle",
    "• `detective`, `pin detective` — guess the year of an archived pin",
    "• `pinsweeper` — play a 5×5 game",
    "• `help` — show this message",
].join("\n");

const PINBOT_MENTION = /(?<![\w@])@pinbot(?![\w-])/i;

const COMMAND_SEPARATOR = new RegExp(`>|${PINBOT_MENTION.source}`, "i");

const SEARCH_PREFIX = /search(?=\s|\(|$)/i;

const SEARCH_COMMAND = /^search(?:\(([0-9]+)\))?\s+([\s\S]+)$/i;

const MAX_SEARCH_RESULTS = 10;

const DEBUG_MENTIONS = process.env.PINBOT_DEBUG_MENTIONS === "true";

const BATTLE_ACTIONS = new Map<string, BattleAction>([
    ["b", BattleAction.Start],
    ["battle", BattleAction.Start],
    ["battle cancel", BattleAction.Cancel],
    ["battle finish", BattleAction.Finish],
]);

type Handler = (message: Message<true>) => Promise<void>;

class Pinbot {
    readonly #pinCache = new PinCache();

    readonly #battles = new PinBattles((message) =>
        this.#pinCache.timestamp(message)
    );

    readonly #detective = new PinDetective();

    readonly #pinsweeper = new Pinsweeper();

    readonly #search = new PinSearch(this.#pinCache);

    constructor(client: Client) {
        client.once(Events.ClientReady, (ready) => {
            log(
                `[pinbot-mentions] ready bot_id=${ready.user.id} typed_alias=@Pinbot diagnostics=${DEBUG_MENTIONS}`
            );
            void this.#warm(ready).catch((error: unknown) =>
                reportError("Pin cache warmup failed", error)
            );
        });

        client.on(Events.GuildCreate, (guild) => {
            void this.#pinCache
                .warm(guild)
                .catch((error: unknown) =>
                    reportError("Pin cache warmup failed", error)
                );
        });

        client.on(Events.MessageCreate, (message) => {
            void this.#command(message).catch((error: unknown) =>
                reportError("Command failed", error)
            );
        });

        client.on(Events.MessageUpdate, (old, updated) => {
            if (
                updated.inGuild() &&
                updated.pinned === true &&
                old.pinned !== true
            ) {
                void this.#forwardUpdatedPin(updated).catch((error: unknown) =>
                    reportError("Pin forwarding failed", error)
                );
            }
        });

        client.on(Events.MessageReactionAdd, (reaction, user) => {
            void this.#battles
                .reaction(reaction, user, "add")
                .catch((error: unknown) =>
                    reportError("Battle reaction failed", error)
                );
        });

        client.on(Events.MessageReactionRemove, (reaction, user) => {
            void this.#battles
                .reaction(reaction, user, "remove")
                .catch((error: unknown) =>
                    reportError("Battle reaction removal failed", error)
                );
        });

        client.on(Events.InteractionCreate, (event) => {
            if (event.isButton()) {
                void this.#button(event).catch((error: unknown) =>
                    reportError("Button interaction failed", error)
                );
            }
        });

        client.on(Events.Error, (error) =>
            reportError("Discord client error", error)
        );
    }

    async #button(event: ButtonInteraction): Promise<void> {
        const cell = PINSWEEPER_BUTTON.exec(event.customId)?.[1];

        if (cell !== undefined) {
            await this.#pinsweeper.button(event, Number(cell));

            return;
        }

        const year = DETECTIVE_BUTTON.exec(event.customId)?.[1];

        if (year !== undefined) {
            await this.#detective.button(event, Number(year));
        }
    }

    async #command(message: Message): Promise<void> {
        const { client, content, mentions } = message;
        const botId = client.user.id;
        const nativeMention = mentions.users.has(botId);
        const typedMention = PINBOT_MENTION.test(content);
        const pinbotRoles = mentions.roles.filter(
            ({ name }) => name.toLowerCase() === "pinbot"
        );
        const roleMention = pinbotRoles.size > 0;
        const context = {
            bot_id: botId,
            channel_id: message.channelId,
            message_id: message.id,
        };
        const logMessage =
            DEBUG_MENTIONS ||
            nativeMention ||
            typedMention ||
            roleMention ||
            mentions.users.size > 0 ||
            mentions.roles.size > 0;

        if (logMessage) {
            log("[pinbot-mentions] received", {
                ...context,
                content: DEBUG_MENTIONS ? content.slice(0, 500) : undefined,
                content_length: content.length,
                mentioned_roles: mentions.roles.map(({ id, name }) => ({
                    id,
                    name,
                })),
                mentioned_user_ids: [...mentions.users.keys()],
                native_mention: nativeMention,
                role_mention: roleMention,
                typed_mention: typedMention,
            });
        }

        if (
            !message.inGuild() ||
            !(nativeMention || typedMention || roleMention)
        ) {
            if (logMessage) {
                log("[pinbot-mentions] skipped", {
                    ...context,
                    reason: message.inGuild()
                        ? "not_addressed_to_bot"
                        : "private_message",
                });
            }

            return;
        }

        // Reposted pins and game replies may themselves contain a Pinbot mention.
        if (message.author.id === botId) {
            return;
        }

        const botMentions = [
            PINBOT_MENTION.source,
            `<@!?${botId}>`,
            ...pinbotRoles.map(({ id }) => `<@&${id}>`),
        ];
        const searchMention = new RegExp(
            `(?:${botMentions.join("|")})\\s*(${SEARCH_PREFIX.source}[\\s\\S]*)`,
            "i"
        );
        const search = searchMention.exec(content)?.[1];
        const command = (content.split(COMMAND_SEPARATOR).at(-1) ?? "").trim();
        const dispatch: readonly [string, Handler] | undefined =
            search === undefined
                ? this.#handler(command)
                : [
                      "search",
                      (request) => this.#searchPins(request, search.trim()),
                  ];

        if (dispatch === undefined) {
            log("[pinbot-mentions] skipped", {
                ...context,
                reason: "unknown_command",
            });

            return;
        }

        const [handler, run] = dispatch;
        const details = { ...context, handler };

        log("[pinbot-mentions] dispatch", details);

        try {
            await run(message);
            log("[pinbot-mentions] completed", details);
        } catch (error) {
            log("[pinbot-mentions] failed", {
                ...details,
                error: error instanceof Error ? error.name : String(error),
            });
            throw error;
        }
    }

    async #forwardUpdatedPin(
        updated: Message<true> | PartialMessage
    ): Promise<void> {
        const message = updated.partial ? await updated.fetch() : updated;

        if (
            message.inGuild() &&
            message.pinned &&
            message.author.id !== message.client.user.id
        ) {
            await message.channel.send({
                embeds: [
                    pinEmbed({
                        message,
                        sourceTimestamp:
                            await this.#pinCache.timestamp(message),
                    }),
                ],
            });
        }
    }

    #handler(command: string): readonly [string, Handler] | undefined {
        const lower = command.toLowerCase();

        if (lower.startsWith("help")) {
            return [
                "help",
                async ({ channel }) => {
                    await channel.send(HELP_MESSAGE);
                },
            ];
        }

        if (lower === "detective" || lower === "pin detective") {
            return [
                "detective",
                (message) => this.#detective.start(message, this.#search),
            ];
        }

        if (lower === "pinsweeper") {
            return ["pinsweeper", (message) => this.#pinsweeper.start(message)];
        }

        const battleAction = BATTLE_ACTIONS.get(lower);

        if (battleAction !== undefined) {
            return [
                "battle",
                (message) =>
                    this.#battles.command(message, battleAction, this.#search),
            ];
        }

        if (lower === "t" || lower === "today") {
            return ["today", (message) => this.#today(message)];
        }

        if (lower.startsWith("ri") || lower.startsWith("randomimage")) {
            return ["randomimage", (message) => this.#random(message, true)];
        }

        if (
            command.startsWith("r") ||
            command.endsWith("r") ||
            command.endsWith("random")
        ) {
            return ["random", (message) => this.#random(message, false)];
        }

        if (
            ["pc", "pincount", "count"].some((prefix) =>
                lower.startsWith(prefix)
            )
        ) {
            return [
                "count",
                async ({ channel }) => {
                    const pins = await readPins(channel, 500);

                    await channel.send(`${pins.length} :pushpin:`);
                },
            ];
        }

        return undefined;
    }

    async #random(
        { channel, guild }: Message<true>,
        imageOnly: boolean
    ): Promise<void> {
        const pin = await this.#search.random(guild, imageOnly);

        if (pin === undefined) {
            await channel.send(
                imageOnly ? "No image pins found." : "No pins found."
            );

            return;
        }

        await channel.send({
            embeds: [
                pinEmbed({
                    message: pin.message,
                    sourceTimestamp: pin.timestamp,
                }),
            ],
        });
    }

    async #searchPins(
        { channel, channelId, guild }: Message<true>,
        command: string
    ): Promise<void> {
        const [, count, phrase] = SEARCH_COMMAND.exec(command) ?? [];
        const limit = count === undefined ? 1 : Number(count);

        if (phrase === undefined || limit < 1 || limit > MAX_SEARCH_RESULTS) {
            await channel.send(
                `Use \`@Pinbot search <phrase>\` or \`@Pinbot search(N) <phrase>\` with N from 1 to ${MAX_SEARCH_RESULTS}.`
            );

            return;
        }

        const matches = await this.#search.phrase(guild, channelId, phrase);

        if (matches.length === 0) {
            await channel.send("No matching pins found.");

            return;
        }

        const shown = Math.min(limit, matches.length);
        let summary = `Found ${matches.length} matching pins.`;

        if (shown < matches.length) {
            summary += ` Showing ${shown}.`;

            if (shown < MAX_SEARCH_RESULTS) {
                const more = Math.min(matches.length, MAX_SEARCH_RESULTS);

                summary += `\nUse \`@Pinbot search(${more}) <phrase>\` to show more.`;
            }
        }

        for (const [index, { message, timestamp }] of matches
            .slice(0, shown)
            .entries()) {
            await channel.send({
                content:
                    index === 0 && matches.length > 1 ? summary : undefined,
                embeds: [pinEmbed({ message, sourceTimestamp: timestamp })],
            });
        }
    }

    async #today({ channel, guild }: Message<true>): Promise<void> {
        await channel.send("Searching the archives…");

        const today = new Date();
        const result = await this.#search.today(guild, today);

        if (result === undefined) {
            await channel.send("go f*** yourself");

            return;
        }

        const { exactMatch, pin } = result;
        const heading = exactMatch ? "ON THIS DAY" : "AROUND THIS TIME";
        const yearsAgo = today.getFullYear() - pin.timestamp.getUTCFullYear();

        await channel.send({
            embeds: [
                pinEmbed({
                    message: pin.message,
                    sourceTimestamp: pin.timestamp,
                    title: `${heading} — ${yearsAgo} YEARS AGO`,
                }),
            ],
        });
    }

    async #warm(client: Client<true>): Promise<void> {
        for (const guild of client.guilds.cache.values()) {
            await this.#pinCache.warm(guild);
        }
    }
}

const { BOT_TOKEN } = process.env;

if (BOT_TOKEN === undefined || BOT_TOKEN.trim() === "") {
    throw new Error("Set BOT_TOKEN before starting Pinbot.");
}

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.DirectMessages,
    ],
    partials: [
        Partials.Channel,
        Partials.Message,
        Partials.Reaction,
        Partials.User,
    ],
});

new Pinbot(client);
await client.login(BOT_TOKEN);
