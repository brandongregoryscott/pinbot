import type { ButtonInteraction, Message } from "discord.js";
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags,
} from "discord.js";
import { compareIds, reportError, shuffle } from "./utils.js";

const SIZE = 5;

const PIN_COUNT = 5;

const CELLS = Array.from({ length: SIZE * SIZE }, (_, cell) => cell);

const PINSWEEPER_BUTTON = /^pinsweeper:(\d{1,2})$/;

const TITLE = "📌 🧹 **Pinsweeper**";

const PINSWEEPER_DURATION = 30 * 60 * 1000;

type Game = {
    board: Board;
    busy: boolean;
    deadline: number;
    lastPlayerId?: string;
    moves: Map<string, number>;
    pending?: Promise<void>;
    timer: NodeJS.Timeout;
};

function neighbors(cell: number): number[] {
    const row = Math.floor(cell / SIZE);
    const column = cell % SIZE;

    return CELLS.filter(
        (other) =>
            other !== cell &&
            Math.abs(row - Math.floor(other / SIZE)) <= 1 &&
            Math.abs(column - (other % SIZE)) <= 1
    );
}

class Board {
    constructor(
        readonly pins?: ReadonlySet<number>,
        readonly revealed: ReadonlySet<number> = new Set(),
        readonly hitPin = false
    ) {}

    get finished(): boolean {
        return this.hitPin || this.won;
    }

    get won(): boolean {
        return this.revealed.size === CELLS.length - PIN_COUNT;
    }

    components(disabled = false): ActionRowBuilder<ButtonBuilder>[] {
        return Array.from({ length: SIZE }, (_, row) => {
            const cells = CELLS.slice(row * SIZE, (row + 1) * SIZE);

            return new ActionRowBuilder<ButtonBuilder>().addComponents(
                cells.map((cell) => {
                    const revealed = this.revealed.has(cell);
                    const pin = this.finished && this.pins?.has(cell) === true;
                    let label = "■";

                    if (pin) {
                        label = "📌";
                    } else if (revealed) {
                        label = String(
                            neighbors(cell).filter(
                                (nearby) => this.pins?.has(nearby) === true
                            ).length
                        );
                    }

                    return new ButtonBuilder()
                        .setCustomId(`pinsweeper:${cell}`)
                        .setDisabled(disabled || this.finished || revealed)
                        .setLabel(label)
                        .setStyle(ButtonStyle.Secondary);
                })
            );
        });
    }

    content(lastPlayerId?: string, expired = false): string {
        let status = `${PIN_COUNT} pins\nClick a square to reveal it.`;

        if (expired) {
            status = "Time ran out. Game over.";
        } else if (this.hitPin) {
            status = "A pin was uncovered. Game over.";
        } else if (this.won) {
            status = "All safe squares cleared!";
        }

        const turn =
            lastPlayerId === undefined
                ? "No turns taken yet."
                : `<@${lastPlayerId}> took the last turn.`;

        return `${TITLE} · ${status}\n${turn}`;
    }

    result(
        moves: ReadonlyMap<string, number>,
        lastPlayerId?: string,
        expired = false
    ): string {
        let outcome = "Time ran out.";

        if (!expired && lastPlayerId !== undefined) {
            outcome = this.won
                ? `<@${lastPlayerId}> won the board by clearing the last safe square!`
                : `<@${lastPlayerId}> lost the board by uncovering a pin.`;
        }

        const turns = [...moves]
            .sort(([leftId, leftCount], [rightId, rightCount]) =>
                rightCount === leftCount
                    ? compareIds(leftId, rightId)
                    : rightCount - leftCount
            )
            .map(
                ([id, count]) =>
                    `<@${id}> · ${count} ${count === 1 ? "turn" : "turns"}`
            );

        return [
            `${TITLE} · ${outcome}`,
            "",
            "**Successful turns**",
            ...(turns.length > 0 ? turns : ["No successful turns."]),
        ].join("\n");
    }

    reveal(cell: number): Board | undefined {
        if (this.finished || !CELLS.includes(cell) || this.revealed.has(cell)) {
            return undefined;
        }

        const pins =
            this.pins ??
            new Set(
                shuffle(CELLS.filter((other) => other !== cell)).slice(
                    0,
                    PIN_COUNT
                )
            );

        if (pins.has(cell)) {
            return new Board(pins, this.revealed, true);
        }

        const revealed = new Set(this.revealed);
        const pending = [cell];

        for (const square of pending) {
            if (!revealed.has(square)) {
                revealed.add(square);

                const adjacent = neighbors(square);

                if (!adjacent.some((other) => pins.has(other))) {
                    pending.push(...adjacent);
                }
            }
        }

        return new Board(pins, revealed);
    }
}

class Pinsweeper {
    readonly #games = new Map<string, Game>();

    async button(event: ButtonInteraction, cell: number): Promise<void> {
        const game = this.#games.get(event.message.id);

        if (game === undefined || game.deadline <= performance.now()) {
            await event.reply({
                content:
                    "This game has ended. Mention me with `pinsweeper` to start a new game.",
                flags: MessageFlags.Ephemeral,
            });

            return;
        }

        if (game.busy) {
            await event.reply({
                content: "A move is in progress. Try again in a moment.",
                flags: MessageFlags.Ephemeral,
            });

            return;
        }

        const board = game.board.reveal(cell);

        if (board === undefined) {
            await event.reply({
                content: "That square can no longer be revealed.",
                flags: MessageFlags.Ephemeral,
            });

            return;
        }

        game.busy = true;
        game.pending = this.#play(event, game, board);

        try {
            await game.pending;
        } finally {
            game.busy = false;
            game.pending = undefined;
        }
    }

    async start(command: Message<true>): Promise<void> {
        const board = new Board();
        const message = await command.channel.send({
            components: board.components(),
            content: board.content(),
        });
        const game: Game = {
            board,
            busy: false,
            deadline: performance.now() + PINSWEEPER_DURATION,
            moves: new Map(),
            timer: setTimeout(() => {
                void this.#expire(message, game).catch((error: unknown) =>
                    reportError("Pinsweeper timer failed", error)
                );
            }, PINSWEEPER_DURATION),
        };

        this.#games.set(message.id, game);
    }

    async #expire(message: Message, game: Game): Promise<void> {
        try {
            await game.pending;
        } catch (error) {
            reportError("Pinsweeper move failed before expiry", error);
        }

        await this.#finish(message, game, true);
    }

    async #finish(
        message: Message,
        game: Game,
        expired = false
    ): Promise<void> {
        if (!this.#games.delete(message.id)) {
            return;
        }

        clearTimeout(game.timer);

        const { board, lastPlayerId, moves } = game;

        try {
            if (expired) {
                await message.edit({
                    allowedMentions: { parse: [] },
                    components: board.components(true),
                    content: board.content(lastPlayerId, true),
                });
            }
        } finally {
            await message.reply({
                allowedMentions: { parse: ["users"], repliedUser: false },
                content: board.result(moves, lastPlayerId, expired),
            });
        }
    }

    async #play(
        event: ButtonInteraction,
        game: Game,
        board: Board
    ): Promise<void> {
        const playerId = event.user.id;

        await event.update({
            allowedMentions: { parse: [] },
            components: board.components(),
            content: board.content(playerId),
        });
        game.board = board;
        game.lastPlayerId = playerId;

        const previousTurns = game.moves.get(playerId) ?? 0;

        game.moves.set(playerId, previousTurns + (board.hitPin ? 0 : 1));

        if (board.finished) {
            await this.#finish(event.message, game);
        }
    }
}

export { Pinsweeper, PINSWEEPER_BUTTON };
