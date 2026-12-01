import type {
    Guild,
    GuildTextBasedChannel,
    Message,
    TextChannel,
} from "discord.js";
import { ChannelType } from "discord.js";
import { compareIds, reportError } from "./utils.js";

const ACTIVE_CHANNEL_TTL = 4 * 60 * 60 * 1000;

const FIRST_DISCORD_CHANNEL_NUMBER = 68;

const HISTORY_PAGE_SIZE = 100;

const PIN_PAGE_SIZE = 50;

const MARKER_PREFIX = "`----------";

const MARKER_SUFFIX = "----------`";

type ArchivedPin = Readonly<{
    message: Message;
    // UTC fields hold the archive's displayed date and time (Slack wall time or Discord UTC−05:00).
    timestamp: Date;
}>;

type PinList = Readonly<{
    byId: ReadonlyMap<string, ArchivedPin>;
    imagePins: readonly ArchivedPin[];
    pins: readonly ArchivedPin[];
}>;

type CacheEntry = {
    expiresAt?: number;
    list?: PinList;
    pending?: Promise<PinList>;
};

function channelNumber(channel: TextChannel): number | undefined {
    const match = channel.name.match(/[0-9]+/);

    return match === null ? undefined : Number(match[0]);
}

function findImage(message: Message) {
    return message.attachments.find(
        (attachment) => attachment.height !== null && attachment.width !== null
    );
}

function discordTimestamp(message: Message): Date {
    return new Date(message.createdTimestamp - 5 * 60 * 60 * 1000);
}

function isTimestampMarker(message: Message): boolean {
    return message.content.includes(MARKER_PREFIX);
}

function markerDate(message: Message): string {
    let date = message.content;

    if (date.startsWith(MARKER_PREFIX)) {
        date = date.slice(MARKER_PREFIX.length);
    }

    if (date.endsWith(MARKER_SUFFIX)) {
        date = date.slice(0, -MARKER_SUFFIX.length);
    }

    return date;
}

function importedTimestamp(message: Message, date?: string): Date {
    if (date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
        const time = message.content.match(/[0-9]{2}:[0-9]{2}/)?.[0] ?? "00:00";
        const timestamp = new Date(`${date}T${time}:00Z`);

        if (
            !Number.isNaN(timestamp.getTime()) &&
            timestamp.toISOString().startsWith(date)
        ) {
            return timestamp;
        }
    }

    return message.createdAt;
}

async function readPins(
    channel: GuildTextBasedChannel,
    limit = Infinity
): Promise<Message[]> {
    const pins = new Map<string, Message>();
    let before: number | undefined;

    while (pins.size < limit) {
        const page = await channel.messages.fetchPins({
            before,
            cache: false,
            limit: Math.min(PIN_PAGE_SIZE, limit - pins.size),
        });

        for (const { message } of page.items) {
            pins.set(message.id, message);
        }

        const cursor = page.items.at(-1)?.pinnedTimestamp;

        if (!page.hasMore || cursor === undefined || cursor === before) {
            break;
        }

        before = cursor;
    }

    return [...pins.values()];
}

async function importedHistory(channel: TextChannel): Promise<Message[]> {
    const messages: Message[] = [];
    let before: string | undefined;

    while (true) {
        const page = await channel.messages.fetch({
            before,
            cache: false,
            limit: HISTORY_PAGE_SIZE,
        });

        messages.push(...page.values());

        if (page.size < HISTORY_PAGE_SIZE) {
            break;
        }

        [before] = [...page.keys()].sort(compareIds);
    }

    return messages.sort((left, right) => compareIds(left.id, right.id));
}

class PinCache {
    readonly #entries = new Map<string, CacheEntry>();

    channels(guild: Guild): TextChannel[] {
        return [...guild.channels.cache.values()].filter(
            (channel): channel is TextChannel =>
                channel.type === ChannelType.GuildText &&
                channelNumber(channel) !== undefined
        );
    }

    async fetch(channel: TextChannel): Promise<PinList> {
        const entry = this.#entries.get(channel.id) ?? {};

        this.#entries.set(channel.id, entry);

        while (entry.pending !== undefined) {
            await entry.pending;
        }

        const active = this.#latestChannel(channel.guild)?.id === channel.id;

        if (entry.list !== undefined) {
            if (
                active &&
                entry.expiresAt !== undefined &&
                performance.now() < entry.expiresAt
            ) {
                return entry.list;
            }

            if (!active && entry.expiresAt === undefined) {
                return entry.list;
            }
        }

        // Fetch once more after a newer numbered channel opens.
        entry.pending = this.#load(channel);

        try {
            entry.list = await entry.pending;
            entry.expiresAt = active
                ? performance.now() + ACTIVE_CHANNEL_TTL
                : undefined;

            return entry.list;
        } finally {
            entry.pending = undefined;
        }
    }

    async timestamp(message: Message): Promise<Date> {
        const { channel } = message;

        if (
            channel.type !== ChannelType.GuildText ||
            !this.#imported(channel)
        ) {
            return discordTimestamp(message);
        }

        const archived = (await this.fetch(channel)).byId.get(message.id);

        if (archived !== undefined) {
            return archived.timestamp;
        }

        const page = await channel.messages.fetch({
            before: message.id,
            cache: false,
            limit: HISTORY_PAGE_SIZE,
        });
        const [marker] = [...page.values()]
            .filter(isTimestampMarker)
            .sort((left, right) => compareIds(right.id, left.id));

        return importedTimestamp(
            message,
            marker === undefined ? undefined : markerDate(marker)
        );
    }

    async warm(guild: Guild): Promise<void> {
        const latest = this.#latestChannel(guild);

        for (const channel of this.channels(guild)) {
            if (channel.id !== latest?.id) {
                try {
                    await this.fetch(channel);
                } catch (error) {
                    reportError(
                        `Could not warm pin cache for channel ${channel.id}`,
                        error
                    );
                }
            }
        }
    }

    #imported(channel: TextChannel): boolean {
        return (
            (channelNumber(channel) ?? Infinity) < FIRST_DISCORD_CHANNEL_NUMBER
        );
    }

    #latestChannel(guild: Guild): TextChannel | undefined {
        return this.channels(guild).sort((left, right) => {
            const numberDifference =
                (channelNumber(right) ?? 0) - (channelNumber(left) ?? 0);

            return numberDifference === 0
                ? compareIds(right.id, left.id)
                : numberDifference;
        })[0];
    }

    async #load(channel: TextChannel): Promise<PinList> {
        const imported = this.#imported(channel);
        const messages = imported
            ? await importedHistory(channel)
            : await readPins(channel);
        const pins: ArchivedPin[] = [];
        let date: string | undefined;

        for (const message of messages) {
            if (isTimestampMarker(message)) {
                date = markerDate(message);
                continue;
            }

            const timestamp = imported
                ? importedTimestamp(message, date)
                : discordTimestamp(message);

            pins.push({ message, timestamp });
        }

        return {
            byId: new Map(pins.map((pin) => [pin.message.id, pin])),
            imagePins: pins.filter(
                ({ message }) => findImage(message) !== undefined
            ),
            pins,
        };
    }
}

export { findImage, PinCache, readPins };
export type { ArchivedPin };
