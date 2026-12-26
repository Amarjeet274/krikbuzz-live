import type { Collection, MongoClient, ClientSession } from "mongodb";
import {
  emptyBudget,
  reserveBudget,
  finishBudget,
  type BudgetState,
  type BudgetStore,
  type Policy,
  type Priority,
  type Outcome,
} from "./ai-scheduler.ts";
type BudgetDocument = BudgetState & { _id: string; revision: number };
// A shared Mongo document serializes admission and stores a rolling 24-hour request ledger.
export class MongoBudget implements BudgetStore {
  private collection: Collection<BudgetDocument>;
  private client: MongoClient;
  private policy: Policy;
  private scope: string;
  constructor(
    client: MongoClient,
    collection: Collection<BudgetDocument>,
    policy: Policy,
    scope: string,
  ) {
    this.client = client;
    this.collection = collection;
    this.policy = policy;
    this.scope = scope;
  }
  async init() {
    try {
      await this.collection.updateOne(
        { _id: this.scope },
        { $setOnInsert: { ...emptyBudget(), revision: 0 } },
        { upsert: true },
      );
    } catch (e: any) {
      if (e.code !== 11000) throw e;
    }
  }
  private async mutate<T>(
    fn: (state: BudgetState) => { state: BudgetState; value: T },
  ) {
    const session = this.client.startSession();
    try {
      return (await session.withTransaction(async () => {
        await this.collection.updateOne(
          { _id: this.scope },
          { $inc: { revision: 1 } },
          { session },
        );
        const doc = await this.collection.findOne(
          { _id: this.scope },
          { session },
        );
        if (!doc) throw Error("AI budget missing");
        const { _id, revision, ...state } = doc;
        const result = fn(state);
        await this.collection.updateOne(
          { _id: this.scope },
          { $set: result.state },
          { session },
        );
        return result.value;
      })) as T;
    } finally {
      await session.endSession();
    }
  }
  async reserve(priority: Priority) {
    return this.mutate((state) => {
      const next = reserveBudget(
        state,
        this.policy,
        priority,
        Date.now(),
        crypto.randomUUID(),
      );
      return { state: next.state, value: next.result };
    });
  }
  async finish(owner: string, outcome: Outcome) {
    return this.mutate((state) => {
      const next = finishBudget(state, owner, outcome, Date.now());
      return { state: next, value: next.cooldownUntil };
    });
  }
}
