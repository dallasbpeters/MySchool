import { neon } from '@neondatabase/serverless'
import { drizzle } from 'drizzle-orm/neon-http'
import * as schema from './schema'

const databaseUrl = process.env.DATABASE_URL

if (!databaseUrl) {
  throw new Error('Missing DATABASE_URL environment variable')
}

// HTTP driver. It has no interactive transactions.
// Use db.batch([...]) when several statements must succeed or fail together.
export const db = drizzle(neon(databaseUrl), { schema })

export * from './schema'
