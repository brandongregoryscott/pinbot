import type {
    Message,
    MessageReaction,
    PartialMessageReaction,
    PartialUser,
    User,
} from "discord.js";
import type { PinSearch } from "./pins.js";
import { BattleStore } from "./battle-store.js";
import { pinEmbed } from "./pins.js";
import { reportError, sample } from "./utils.js";

const BATTLE_DURATION = 5 * 60 * 1000;

const BATTLE_VOTER_COUNT = 3;

const EMOJI_A = "🅰️";

const EMOJI_B = "🅱️";

const BattleAction = {
    Cancel: "cancel",
    Finish: "finish",
    Start: "start",
} as const;

type BattleAction = (typeof BattleAction)[keyof typeof BattleAction];

type Battle = {
    command: Message<true>;
    messageId?: string;
    pins: readonly [Message, Message];
    timer?: NodeJS.Timeout;
};

class PinBattles {
    readonly #store = new BattleStore();

    #active?: Battle;

    constructor(
        private readonly archiveTimestamp: (message: Message) => Promise<Date>
    ) {}

    async command(
        message: Message<true>,
        action: BattleAction,
        search: PinSearch
    ): Promise<void> {
        if (action === BattleAction.Finish || action === BattleAction.Cancel) {
            const battle = this.#active;

            if (battle === undefined) {
                await message.channel.send("There is no battle underway.");
            } else if (action === BattleAction.Cancel) {
                this.#close(battle);
                await message.channel.send("The battle has been cancelled.");
            } else {
                await this.#resolve(battle);
            }

            return;
        }

        if (this.#active !== undefined) {
            await message.channel.send("A battle is already underway.");

            return;
        }

        const pins = await search.battle(message.guild);

        if (pins === undefined) {
            await message.channel.send("I could not find two pins to battle.");

            return;
        }

        if (this.#active !== undefined) {
            await message.channel.send("A battle is already underway.");

            return;
        }

        const [a, b] = pins;
        const battle: Battle = {
            command: message,
            pins: [a.message, b.message],
        };

        this.#active = battle;

        const letsgo =
            message.guild.emojis.cache
                .find(({ name }) => name === "letsgo")
                ?.toString() ?? ":letsgo:";
        const banner = [letsgo, letsgo, letsgo].join(" ");

        try {
            const posted = await message.channel.send({
                content: `${banner} **PIN BATTLE** ${banner}\n\n\u200b`,
                embeds: [
                    pinEmbed({
                        message: a.message,
                        sourceTimestamp: a.timestamp,
                        title: EMOJI_A,
                    }),
                    pinEmbed({
                        message: b.message,
                        sourceTimestamp: b.timestamp,
                        title: EMOJI_B,
                    }),
                ],
            });

            if (this.#active !== battle) {
                return;
            }

            battle.messageId = posted.id;
            battle.timer = setTimeout(() => {
                void this.#resolve(battle).catch((error: unknown) =>
                    reportError("Battle timer failed", error)
                );
            }, BATTLE_DURATION);
            await posted.react(EMOJI_A);
            await posted.react(EMOJI_B);
        } catch (error) {
            if (this.#active === battle && battle.messageId === undefined) {
                this.#close(battle);
            }

            throw error;
        }
    }

    async reaction(
        reaction: MessageReaction | PartialMessageReaction,
        user: PartialUser | User,
        change: "add" | "remove"
    ): Promise<void> {
        const battle = this.#active;
        const { id, name } = reaction.emoji;

        if (
            battle === undefined ||
            battle.messageId !== reaction.message.id ||
            id !== null ||
            (name !== EMOJI_A && name !== EMOJI_B)
        ) {
            return;
        }

        const account = user.partial ? await user.fetch() : user;

        if (account.bot || this.#active !== battle) {
            return;
        }

        const side = name === EMOJI_A ? "A" : "B";

        if (change === "remove") {
            this.#store.removeVote(account.id, side);
        } else {
            this.#store.recordVote(account.id, side);
        }

        if (this.#store.voterCount >= BATTLE_VOTER_COUNT) {
            await this.#resolve(battle);
        }
    }

    #close(battle: Battle): void {
        clearTimeout(battle.timer);
        this.#store.clearVotes();
        this.#active = undefined;
    }

    async #resolve(battle: Battle): Promise<void> {
        if (this.#active !== battle) {
            return;
        }

        const [a, b] = battle.pins;
        const {
            aVotes,
            bVotes,
            winner: winnerLabel,
        } = this.#store.resolve([a.id, b.id]);

        this.#close(battle);

        const { channel } = battle.command;

        if (winnerLabel === undefined) {
            const choice = sample(["A", "B"]);

            await channel.send(
                `Fine then, I guess I'll have to choose.\n\nPinbot chooses ${choice}.\n\nThe battle is recorded as a draw (${aVotes}–${bVotes}).`
            );

            return;
        }

        const winner = winnerLabel === "A" ? a : b;
        const loserLabel = winnerLabel === "A" ? "B" : "A";
        const embeds = [];

        try {
            const freshWinner = await winner.channel.messages.fetch({
                cache: false,
                force: true,
                message: winner.id,
            });

            embeds.push(
                pinEmbed({
                    message: freshWinner,
                    sourceTimestamp: await this.archiveTimestamp(freshWinner),
                })
            );
        } catch (error) {
            reportError("Could not showcase winning pin", error);
        }

        await channel.send({
            content: `✨ **･ﾟ✧ PIN ${winnerLabel} WINS ✧ﾟ･** ✨\n\n🏆 ${winnerLabel} defeats ${loserLabel}, ${Math.max(aVotes, bVotes)}–${Math.min(aVotes, bVotes)}. 🏆\n\n**WINNERRRRRRRRRRR**`,
            embeds,
        });
    }
}

export { BattleAction, PinBattles };
