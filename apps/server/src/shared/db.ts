import { MongoClient, type Db } from 'mongodb';

export interface Database {
  db: Db;
  ping(): Promise<void>;
  close(): Promise<void>;
}

/** One shared MongoDB connection for all Finobix modules. Brainer keeps its own. */
export async function connectDatabase(uri: string, name: string): Promise<Database> {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
  await client.connect();
  const db = client.db(name);
  return {
    db,
    ping: async () => {
      await db.command({ ping: 1 });
    },
    close: () => client.close(),
  };
}
