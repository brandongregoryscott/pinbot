import { randomInt } from "node:crypto";

function sample<T>(items: readonly T[]): T | undefined {
    return items.length === 0 ? undefined : items[randomInt(items.length)];
}

function shuffle<T>(items: readonly T[]): T[] {
    const remaining = [...items];
    const shuffled: T[] = [];

    while (remaining.length > 0) {
        const index = randomInt(remaining.length);

        shuffled.push(...remaining.splice(index, 1));
    }

    return shuffled;
}

function compareIds(left: string, right: string): number {
    return left.length === right.length
        ? left.localeCompare(right)
        : left.length - right.length;
}

function log(message: string, details?: object): void {
    process.stdout.write(
        details === undefined
            ? `${message}\n`
            : `${message} ${JSON.stringify(details)}\n`
    );
}

function reportError(context: string, error: unknown): void {
    const description = error instanceof Error ? error.message : String(error);

    process.stderr.write(`${context}: ${description}\n`);
}

export { compareIds, log, reportError, sample, shuffle };
