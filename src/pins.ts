import type { APIEmbed, Guild, Message, TextChannel } from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import type { ArchivedPin, PinArchive } from "./pin-archive.js";
import { findImage } from "./pin-archive.js";
import { sample, shuffle } from "./utils.js";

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

function pinEmbed(message: Message, source?: Date, title?: string): APIEmbed {
    const description = message.content.replaceAll(/`[0-9]{2}:[0-9]{2}` /g, "");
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

    if (source !== undefined) {
        const channelName =
            "name" in message.channel ? message.channel.name : "unknown";
        const time = TIME_FORMAT.format(source).replaceAll(/\s/g, " ");

        embed.url = message.url;
        embed.fields = [
            {
                name: "\u200b",
                value: `[#${channelName} • ${DATE_FORMAT.format(source)} ${time}](${message.url})`,
            },
        ];
    }

    return embed;
}

function detectiveArchiveChannel(channel: TextChannel): boolean {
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
    constructor(private readonly archive: PinArchive) {}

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
        const channels = this.archive
            .channels(guild)
            .filter(
                (channel) =>
                    channel.id === channelId || detectiveArchiveChannel(channel)
            );
        let answer: ArchivedPin | undefined;
        const years = new Set<number>();

        for (const channel of shuffle(channels).slice(
            0,
            MAX_IMAGE_CHANNEL_ATTEMPTS
        )) {
            const { pins } = await this.archive.fetch(channel);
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

    async random(
        guild: Guild,
        imageOnly = false
    ): Promise<ArchivedPin | undefined> {
        const channels = shuffle(this.archive.channels(guild));

        for (const channel of imageOnly
            ? channels.slice(0, MAX_IMAGE_CHANNEL_ATTEMPTS)
            : channels) {
            const list = await this.archive.fetch(channel);
            const pin = sample(imageOnly ? list.imagePins : list.pins);

            if (pin !== undefined) {
                return pin;
            }
        }

        return undefined;
    }

    async today(guild: Guild, today = new Date()) {
        const channels = this.archive.channels(guild);
        const year = today.getFullYear();
        const historical: ArchivedPin[] = [];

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
                batch.map((channel) => this.archive.fetch(channel))
            );

            for (const { pins } of lists) {
                for (const pin of pins) {
                    if (pin.timestamp.getUTCFullYear() !== year) {
                        historical.push(pin);
                    }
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
}

export { pinEmbed, PinSearch };
