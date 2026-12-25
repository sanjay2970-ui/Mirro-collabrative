import 'dotenv/config'
import jwt from 'jsonwebtoken'
import bcrypt from 'bcryptjs'
import { q } from './db.js'

const SECRET = process.env.JWT_SECRET
if (!SECRET || SECRET.length < 32) throw new Error('Set JWT_SECRET (32+ characters) in server/.env')

const DUMMY = bcrypt.hashSync('not-a-real-password', 12)
export const verify = (token) => jwt.verify(token, SECRET, { algorithms: ['HS256'] }).sub
export const issueToken = (id) => jwt.sign({ sub: id }, SECRET, { algorithm: 'HS256', expiresIn: '7d' })
const session = (u) => ({
  token: issueToken(u.id),
  user: { id: u.id, email: u.email, name: u.name },
})
export const fail = (status, message) => { throw Object.assign(new Error(message), { status }) }
export const str = (v, max = 100) =>
  typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : fail(400, 'Missing or too long field')

export async function signup(req, res) {
  const email = str(req.body.email, 200).toLowerCase()
  const name = str(req.body.name)
  const password = String(req.body.password ?? '')
  if (password.length < 8 || Buffer.byteLength(password) > 72) fail(400, 'Password must be 8 to 72 characters')
  const [user] = await q(`INSERT INTO users (email,name,password_hash) VALUES ($1,$2,$3)
    ON CONFLICT (email) DO NOTHING RETURNING *`, [email, name, await bcrypt.hash(password, 12)])
  if (!user) fail(409, 'Email already registered')
  res.status(201).json(session(user))
}

export async function login(req, res) {
  const [user] = await q('SELECT * FROM users WHERE email=$1', [String(req.body.email).trim().toLowerCase()])
  const ok = await bcrypt.compare(String(req.body.password), user?.password_hash ?? DUMMY)
  if (!user || !ok) fail(401, 'Wrong email or password')
  res.json(session(user))
}

export function requireAuth(req, _res, next) {
  try { req.userId = verify(req.headers.authorization?.replace('Bearer ', '')) }
  catch { fail(401, 'Please log in') }
  next()
}
