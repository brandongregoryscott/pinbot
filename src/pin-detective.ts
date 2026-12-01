import type { APIEmbed, ButtonInteraction, Message } from "discord.js";
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags,
} from "discord.js";
import type { PinSearch } from "./pins.js";
import { pinEmbed } from "./pins.js";
import { reportError, shuffle } from "./utils.js";

const DETECTIVE_BUTTON = /^pin-detective:(\d{4})$/;

const TITLE = "📌 🕵️ **Pin Detective**";

const DURATION_MINUTES = 5;

const GUESS_LIMIT = 3;

const CHOICE_COUNT = 4;

const ALREADY_UNDERWAY =
    "A Pin Detective round is already underway in this channel.";

type Round = {
    answer: number;
    choices: number[];
    clue: APIEmbed;
    guesses: Map<string, number>;
    source: string;
};

type PostedRound = {
    deadline: number;
    message: Message;
    pending?: Promise<unknown>;
    timer: NodeJS.Timeout;
} & Round;

function yearChoices(answer: number, years: number[]): number[] {
    const current = new Date().getFullYear();
    const first = Math.min(answer - 3, current - 6);
    const last = Math.min(answer + 3, current);
    const nearby: number[] = [];
    const other: number[] = [];

    for (const year of years) {
        if (year !== answer) {
            (year >= first && year <= last ? nearby : other).push(year);
        }
    }

    return shuffle([
        answer,
        ...[...shuffle(nearby), ...shuffle(other)].slice(0, CHOICE_COUNT - 1),
    ]);
}

function roundContent(round: Round): string {
    const players = [...round.guesses.keys()].map((id) => `<@${id}>`);
    let participation = "No guesses yet.";

    if (players.length === 1) {
        participation = `${players[0]} has guessed.`;
    } else if (players.length > 1) {
        participation = `${players.slice(0, -1).join(", ")} and ${players.at(-1)} have guessed.`;
    }

    return `${TITLE} · What year is this pin from? The round ends after ${GUESS_LIMIT} guesses or ${DURATION_MINUTES} minutes.\n${participation}`;
}

function summary(round: Round): string {
    const correct = [...round.guesses.values()].filter(
        (year) => year === round.answer
    ).length;
    const participation =
        round.guesses.size === 0
            ? "No guesses were submitted."
            : `${correct} of ${round.guesses.size} guessed correctly.`;

    return `${TITLE} · The answer was **${round.answer}**. ${participation}\n[View the original pin](${round.source})`;
}

function components(round: Round): ActionRowBuilder<ButtonBuilder>[] {
    return [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
            round.choices.map((year) =>
                new ButtonBuilder()
                    .setCustomId(`pin-detective:${year}`)
                    .setLabel(String(year))
                    .setStyle(ButtonStyle.Secondary)
            )
        ),
    ];
}

class PinDetective {
    readonly #rounds = new Map<string, PostedRound>();

    readonly #starting = new Set<string>();

    async button(event: ButtonInteraction, year: number): Promise<void> {
        const round = this.#rounds.get(event.channelId);
        let response = "This Pin Detective round has ended.";
        let accepted = false;

        if (
            round?.message.id === event.message.id &&
            round.deadline > performance.now() &&
            round.guesses.size < GUESS_LIMIT
        ) {
            if (!round.choices.includes(year)) {
                response = "That year is unavailable for this round.";
            } else if (round.guesses.has(event.user.id)) {
                response = "You already guessed this round.";
            } else {
                round.guesses.set(event.user.id, year);
                response = `Guess recorded for ${year}.`;
                accepted = true;
            }
        }

        try {
            await event.reply({
                content: response,
                flags: MessageFlags.Ephemeral,
            });
        } finally {
            if (
                accepted &&
                round !== undefined &&
                this.#rounds.get(event.channelId) === round
            ) {
                if (round.guesses.size === GUESS_LIMIT) {
                    await this.#finish(event.channelId, round);
                } else {
                    await this.#editRound(round);
                }
            }
        }
    }

    async start(command: Message<true>, search: PinSearch): Promise<void> {
        const { channelId, guild } = command;

        if (this.#rounds.has(channelId) || this.#starting.has(channelId)) {
            await command.channel.send(ALREADY_UNDERWAY);

            return;
        }

        this.#starting.add(channelId);

        try {
            const { answer, years } = await search.detective(
                guild,
                channelId,
                CHOICE_COUNT
            );

            if (answer === undefined) {
                await command.channel.send(
                    "I could not find an archived pin for this round."
                );

                return;
            }

            const year = answer.timestamp.getUTCFullYear();
            const round: Round = {
                answer: year,
                choices: yearChoices(year, years),
                clue: pinEmbed(answer.message),
                guesses: new Map(),
                source: answer.message.url,
            };
            const message = await command.channel.send({
                allowedMentions: { parse: [] },
                components: components(round),
                content: roundContent(round),
                embeds: [round.clue],
            });
            const duration = DURATION_MINUTES * 60 * 1000;
            const posted: PostedRound = {
                ...round,
                deadline: performance.now() + duration,
                message,
                timer: setTimeout(() => {
                    void this.#finish(channelId, posted).catch(
                        (error: unknown) =>
                            reportError("Pin Detective timer failed", error)
                    );
                }, duration),
            };

            this.#rounds.set(channelId, posted);
        } finally {
            this.#starting.delete(channelId);
        }
    }

    async #editRound(round: PostedRound): Promise<void> {
        const { channelId } = round.message;
        const { pending } = round;

        round.pending = (async () => {
            await pending?.catch(() => undefined);

            if (this.#rounds.get(channelId) === round) {
                await round.message.edit({
                    allowedMentions: { parse: [] },
                    components: components(round),
                    content: roundContent(round),
                    embeds: [round.clue],
                });
            }
        })();

        await round.pending;
    }

    async #finish(channelId: string, round: PostedRound): Promise<void> {
        if (this.#rounds.get(channelId) !== round) {
            return;
        }

        this.#rounds.delete(channelId);
        clearTimeout(round.timer);

        const content = summary(round);
        const guesses = [...round.guesses].map(
            ([id, year]) =>
                `<@${id}> guessed ${year} — ${year === round.answer ? "correct" : "incorrect"}.`
        );

        try {
            await round.pending?.catch(() => undefined);

            await round.message.edit({ components: [], content });
        } finally {
            await round.message.reply({
                allowedMentions: { parse: ["users"], repliedUser: false },
                content:
                    guesses.length === 0
                        ? content
                        : [content, "", ...guesses].join("\n"),
            });
        }
    }
}

export { DETECTIVE_BUTTON, PinDetective };
