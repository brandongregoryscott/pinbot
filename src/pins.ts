import type { APIEmbed, Guild, Message, TextChannel } from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import type { ArchivedPin, PinCache } from "./pin-cache.js";
import { findImage } from "./pin-cache.js";
import { compareIds, sample, shuffle } from "./utils.js";

const MAX_IMAGE_CHANNEL_ATTEMPTS = 10;

const ARCHIVE_SEARCH_CONCURRENCY = 5;

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "numeric",
    timeZone: "UTC",
    year: "numeric",
});

const TIME_FORMAT = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
});

type PinEmbedOptions = {
    message: Message;
    sourceTimestamp?: Date;
    title?: string;
};

function pinText(content: string): string {
    return content.replaceAll(/`[0-9]{2}:[0-9]{2}` /g, "");
}

function searchWords(text: string): string[] {
    return (
        text
            .normalize("NFKC")
            .toLowerCase()
            .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
    );
}

function oneEditApart(word: string, query: string): boolean {
    if (query.length < 4 || Math.abs(word.length - query.length) > 1) {
        return false;
    }

    let index = 0;

    while (
        index < Math.min(word.length, query.length) &&
        word[index] === query[index]
    ) {
        index++;
    }

    if (word.length > query.length) {
        return word.slice(index + 1) === query.slice(index);
    }

    if (word.length < query.length) {
        return word.slice(index) === query.slice(index + 1);
    }

    return (
        word.slice(index + 1) === query.slice(index + 1) ||
        (word[index] === query[index + 1] &&
            word[index + 1] === query[index] &&
            word.slice(index + 2) === query.slice(index + 2))
    );
}

function phraseDistance(words: string[], phrase: string[]): number {
    let best = Infinity;

    for (let start = 0; start <= words.length - phrase.length; start++) {
        let distance = 0;

        for (const [offset, query] of phrase.entries()) {
            const word = words[start + offset];

            if (word === query) {
                continue;
            }

            if (
                distance === 1 ||
                word === undefined ||
                !oneEditApart(word, query)
            ) {
                distance = Infinity;
                break;
            }

            distance++;
        }

        if (distance === 0) {
            return 0;
        }

        best = Math.min(best, distance);
    }

    return best;
}

function pinEmbed(options: PinEmbedOptions): APIEmbed {
    const { message, sourceTimestamp, title } = options;
    const description = pinText(message.content);
    const image = findImage(message);
    const embed: APIEmbed = {
        author: {
            icon_url: message.author.displayAvatarURL(),
            name: message.member?.displayName ?? message.author.displayName,
        },
        title,
    };

    if (description !== "") {
        embed.description = description;
    }

    if (image !== undefined) {
        // Discord signs CDN URLs on delivery. A cached signature may have expired.
        embed.image = { url: image.url.split("?")[0] ?? image.url };
    }

    if (sourceTimestamp !== undefined) {
        const channelName =
            "name" in message.channel ? message.channel.name : "unknown";
        const time = TIME_FORMAT.format(sourceTimestamp).replaceAll(/\s/g, " ");

        embed.url = message.url;
        embed.fields = [
            {
                name: "\u200b",
                value: `[#${channelName} • ${DATE_FORMAT.format(sourceTimestamp)} ${time}](${message.url})`,
            },
        ];
    }

    return embed;
}

function publicArchiveChannel(channel: TextChannel): boolean {
    const { everyone } = channel.guild.roles;
    const required =
        PermissionFlagsBits.ViewChannel |
        PermissionFlagsBits.ReadMessageHistory;
    const overwrites = channel.permissionOverwrites.cache;
    const allowed =
        everyone.permissions.bitfield |
        (overwrites.get(everyone.id)?.allow.bitfield ?? 0n);

    return (
        !channel.nsfw &&
        (allowed & required) === required &&
        !overwrites.some(({ deny }) => (deny.bitfield & required) !== 0n)
    );
}

class PinSearch {
    constructor(private readonly pinCache: PinCache) {}

    async battle(
        guild: Guild
    ): Promise<readonly [ArchivedPin, ArchivedPin] | undefined> {
        const first = await this.random(guild);

        if (first === undefined) {
            return undefined;
        }

        for (let attempt = 1; attempt < 50; attempt++) {
            const second = await this.random(guild);

            if (second === undefined) {
                break;
            }

            if (first.message.id !== second.message.id) {
                return [first, second];
            }
        }

        return undefined;
    }

    async detective(guild: Guild, channelId: string, choiceCount: number) {
        const channels = this.pinCache
            .channels(guild)
            .filter(
                (channel) =>
                    channel.id === channelId || publicArchiveChannel(channel)
            );
        let answer: ArchivedPin | undefined;
        const years = new Set<number>();

        for (const channel of shuffle(channels).slice(
            0,
            MAX_IMAGE_CHANNEL_ATTEMPTS
        )) {
            const { pins } = await this.pinCache.fetch(channel);
            const candidates = pins.filter(
                ({ message }) =>
                    message.content !== "" || findImage(message) !== undefined
            );

            answer ??= sample(candidates);

            for (const { timestamp } of candidates) {
                years.add(timestamp.getUTCFullYear());
            }

            if (years.size >= choiceCount) {
                break;
            }
        }

        return { answer, years: [...years] };
    }

    async phrase(guild: Guild, channelId: string, query: string) {
        const phrase = searchWords(query);
        const matches: { distance: number; pin: ArchivedPin }[] = [];

        if (phrase.length === 0) {
            return [];
        }

        const channels = this.pinCache
            .channels(guild)
            .filter(
                (channel) =>
                    channel.id === channelId || publicArchiveChannel(channel)
            );

        for await (const pins of this.#archivePins(channels)) {
            for (const pin of pins) {
                const words = searchWords(pinText(pin.message.content));
                const distance = phraseDistance(words, phrase);

                if (distance !== Infinity) {
                    matches.push({ distance, pin });
                }
            }
        }

        return matches
            .sort((left, right) => {
                if (left.distance !== right.distance) {
                    return left.distance - right.distance;
                }

                const newerFirst =
                    right.pin.timestamp.getTime() -
                    left.pin.timestamp.getTime();

                return newerFirst === 0
                    ? compareIds(right.pin.message.id, left.pin.message.id)
                    : newerFirst;
            })
            .map(({ pin }) => pin);
    }

    async random(
        guild: Guild,
        imageOnly = false
    ): Promise<ArchivedPin | undefined> {
        const channels = shuffle(this.pinCache.channels(guild));

        for (const channel of imageOnly
            ? channels.slice(0, MAX_IMAGE_CHANNEL_ATTEMPTS)
            : channels) {
            const list = await this.pinCache.fetch(channel);
            const pin = sample(imageOnly ? list.imagePins : list.pins);

            if (pin !== undefined) {
                return pin;
            }
        }

        return undefined;
    }

    async today(guild: Guild, today = new Date()) {
        const channels = this.pinCache.channels(guild);
        const year = today.getFullYear();
        const historical: ArchivedPin[] = [];

        for await (const pins of this.#archivePins(channels)) {
            for (const pin of pins) {
                if (pin.timestamp.getUTCFullYear() !== year) {
                    historical.push(pin);
                }
            }
        }

        for (let daysAway = 0; daysAway <= 3; daysAway++) {
            const dates = (daysAway === 0 ? [0] : [-daysAway, daysAway]).map(
                (offset) =>
                    new Date(year, today.getMonth(), today.getDate() + offset)
            );
            const matches = historical.filter(({ timestamp }) =>
                dates.some(
                    (date) =>
                        date.getMonth() === timestamp.getUTCMonth() &&
                        date.getDate() === timestamp.getUTCDate()
                )
            );
            const pin = sample(matches);

            if (pin !== undefined) {
                return { exactMatch: daysAway === 0, pin };
            }
        }

        return undefined;
    }

    async *#archivePins(channels: TextChannel[]) {
        for (
            let offset = 0;
            offset < channels.length;
            offset += ARCHIVE_SEARCH_CONCURRENCY
        ) {
            const batch = channels.slice(
                offset,
                offset + ARCHIVE_SEARCH_CONCURRENCY
            );
            const lists = await Promise.all(
                batch.map((channel) => this.pinCache.fetch(channel))
            );

            for (const { pins } of lists) {
                yield pins;
            }
        }
    }
}

export { pinEmbed, PinSearch };
