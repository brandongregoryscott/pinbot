type BattleSide = "A" | "B";

type BattleOutcome = {
    aVotes: number;
    bVotes: number;
    winner: BattleSide | undefined;
};

type PinRecord = { losses: number; wins: number };

class BattleStore {
    readonly #records = new Map<string, PinRecord>();

    readonly #votes = new Map<string, BattleSide>();

    get voterCount(): number {
        return this.#votes.size;
    }

    clearVotes(): void {
        this.#votes.clear();
    }

    recordVote(userId: string, side: BattleSide): void {
        this.#votes.set(userId, side);
    }

    removeVote(userId: string, side: BattleSide): void {
        if (this.#votes.get(userId) === side) {
            this.#votes.delete(userId);
        }
    }

    resolve(pinIds: readonly [string, string]): BattleOutcome {
        const [aVotes, bVotes] = this.#tally();

        if (aVotes === bVotes) {
            return { aVotes, bVotes, winner: undefined };
        }

        const [pinAId, pinBId] = pinIds;
        const aWon = aVotes > bVotes;

        this.#record(aWon ? pinAId : pinBId).wins++;
        this.#record(aWon ? pinBId : pinAId).losses++;

        return { aVotes, bVotes, winner: aWon ? "A" : "B" };
    }

    #record(id: string): PinRecord {
        const record = this.#records.get(id) ?? { losses: 0, wins: 0 };

        this.#records.set(id, record);

        return record;
    }

    #tally(): [number, number] {
        let aVotes = 0;

        for (const side of this.#votes.values()) {
            if (side === "A") {
                aVotes++;
            }
        }

        return [aVotes, this.#votes.size - aVotes];
    }
}

export { BattleStore };
