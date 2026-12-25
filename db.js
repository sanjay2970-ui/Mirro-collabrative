import 'dotenv/config'
import { readFileSync } from 'node:fs'
import pg from 'pg'

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
export const q = async (sql, args) => (await pool.query(sql, args)).rows
export const migrate = () => pool.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'))

export const boardRole = async (boardId, userId) =>
  (await q(`SELECT m.role FROM boards b JOIN members m USING (workspace_id)
            WHERE b.id=$1 AND m.user_id=$2`, [boardId, userId]))[0]?.role
