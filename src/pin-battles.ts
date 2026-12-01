import type {
    Message,
    MessageReaction,
    PartialMessageReaction,
    PartialUser,
    User,
} from "discord.js";
import type { PinSearch } from "./pins.js";
import { pinEmbed } from "./pins.js";
import { reportError, sample } from "./utils.js";

const BATTLE_DURATION = 5 * 60 * 1000;

const BATTLE_VOTER_COUNT = 3;

const EMOJI_A = "🅰️";

const EMOJI_B = "🅱️";

type Battle = {
    command: Message<true>;
    messageId?: string;
    pins: readonly [Message, Message];
    timer?: NodeJS.Timeout;
    votes: Map<string, string>;
};

type PinRecord = { losses: number; wins: number };

class PinBattles {
    readonly #records = new Map<string, PinRecord>();

    #active?: Battle;

    constructor(
        private readonly archiveTimestamp: (message: Message) => Promise<Date>
    ) {}

    async command(
        message: Message<true>,
        action: string,
        search: PinSearch
    ): Promise<void> {
        if (action === "finish" || action === "cancel") {
            const battle = this.#active;

            if (battle === undefined) {
                await message.channel.send("There is no battle underway.");
            } else if (action === "cancel") {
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
            votes: new Map(),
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
                    pinEmbed(a.message, a.timestamp, EMOJI_A),
                    pinEmbed(b.message, b.timestamp, EMOJI_B),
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
        removed: boolean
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

        const pinId = battle.pins[name === EMOJI_A ? 0 : 1].id;

        if (removed) {
            if (battle.votes.get(account.id) === pinId) {
                battle.votes.delete(account.id);
            }
        } else {
            battle.votes.set(account.id, pinId);
        }

        if (battle.votes.size >= BATTLE_VOTER_COUNT) {
            await this.#resolve(battle);
        }
    }

    #close(battle: Battle): void {
        clearTimeout(battle.timer);
        this.#active = undefined;
    }

    #record(id: string): PinRecord {
        const record = this.#records.get(id) ?? { losses: 0, wins: 0 };

        this.#records.set(id, record);

        return record;
    }

    async #resolve(battle: Battle): Promise<void> {
        if (this.#active !== battle) {
            return;
        }

        this.#close(battle);

        const [a, b] = battle.pins;
        const aVotes = [...battle.votes.values()].filter(
            (id) => id === a.id
        ).length;
        const bVotes = battle.votes.size - aVotes;
        const { channel } = battle.command;

        if (aVotes === bVotes) {
            const choice = sample(["A", "B"]);

            await channel.send(
                `Fine then, I guess I'll have to choose.\n\nPinbot chooses ${choice}.\n\nThe battle is recorded as a draw (${aVotes}–${bVotes}).`
            );

            return;
        }

        const [winner, loser] = aVotes > bVotes ? [a, b] : [b, a];

        this.#record(winner.id).wins++;
        this.#record(loser.id).losses++;

        const winnerLabel = winner === a ? "A" : "B";
        const loserLabel = winner === a ? "B" : "A";
        const embeds = [];

        try {
            const freshWinner = await winner.channel.messages.fetch({
                cache: false,
                force: true,
                message: winner.id,
            });

            embeds.push(
                pinEmbed(freshWinner, await this.archiveTimestamp(freshWinner))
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

export { PinBattles };
