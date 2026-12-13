import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { nextCookies } from 'better-auth/next-js'
import bcrypt from 'bcryptjs'
import { Resend } from 'resend'
import { db } from '@/lib/db'
import { EMAIL_FROM } from '@/lib/email'
import {
  account,
  profiles,
  session,
  user,
  verification,
} from '@/lib/db/schema'

const googleClientId = process.env.GOOGLE_CLIENT_ID
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET

// Other addresses the app runs on (preview deploys, other ports). Comma list.
// Browser calls from an address that is not here or BETTER_AUTH_URL get a 403.
const trustedOrigins = (process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)

// Resend does not throw. It returns the error. This function throws, so a
// failed email is never reported as sent.
async function sendEmail(to: string, subject: string, html: string) {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) throw new Error('RESEND_API_KEY is not set. Email not sent.')
  const { error } = await new Resend(apiKey).emails.send({
    from: EMAIL_FROM,
    to,
    subject,
    html,
  })
  if (error) throw new Error(`Email not sent: ${error.message}`)
}

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

export const auth = betterAuth({
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema: { user, session, account, verification },
  }),
  trustedOrigins,
  databaseHooks: {
    user: {
      create: {
        // Every user needs a profile row, or validateAuth rejects them.
        // /api/signup then sets the real role and parent.
        after: async (newUser) => {
          await db
            .insert(profiles)
            .values({
              id: newUser.id,
              email: newUser.email,
              name: newUser.name || newUser.email.split('@')[0],
              role: 'parent',
            })
            .onConflictDoNothing({ target: profiles.id })
            .catch((error) =>
              console.error('Default profile creation failed:', error),
            )
        },
      },
    },
  },
  advanced: {
    // UUID ids. Users copied from Supabase keep their old ids.
    database: { generateId: 'uuid' },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 6,
    // A stolen session must not survive a password reset.
    revokeSessionsOnPasswordReset: true,
    // bcrypt, the same hash Supabase used. Copied users keep their passwords.
    password: {
      hash: (password) => bcrypt.hash(password, 10),
      verify: ({ hash, password }) => bcrypt.compare(password, hash),
    },
    // A new user must click the link in the email before they can log in.
    // Without this, anyone can sign up with an email they do not own.
    requireEmailVerification: true,
    sendResetPassword: async ({ user, url }) => {
      await sendEmail(
        user.email,
        'Reset your MySchool password',
        `<p>Hello${user.name ? ` ${escapeHtml(user.name)}` : ''},</p>
<p>Click the link below to set a new password. The link works for 1 hour.</p>
<p><a href="${url}">Reset my password</a></p>
<p>If you did not ask for this, ignore this email.</p>`,
      )
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    // A login before the email is confirmed sends the link again.
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      await sendEmail(
        user.email,
        'Confirm your MySchool email',
        `<p>Hello${user.name ? ` ${escapeHtml(user.name)}` : ''},</p>
<p>Click the link below to confirm your email and open MySchool.</p>
<p><a href="${url}">Confirm my email</a></p>
<p>If you did not sign up, ignore this email.</p>`,
      )
    },
  },
  socialProviders:
    googleClientId && googleClientSecret
      ? {
          google: {
            clientId: googleClientId,
            clientSecret: googleClientSecret,
          },
        }
      : {},
  account: {
    accountLinking: {
      enabled: true,
      trustedProviders: ['google'],
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 7, // 7 days
  },
  // Must be last. It lets route handlers and server actions set cookies.
  plugins: [nextCookies()],
})

export type AuthSession = typeof auth.$Infer.Session
