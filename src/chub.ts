// chub.ai gateway client. Ported from openclaude's src/services/chubApi/client.ts.
//
// `fetch` only — no dependency, nothing to install, which is what lets this
// package be loaded by absolute path like every other extension in this repo.
//
// Every call takes an explicit AbortSignal or falls back to a timeout. A hung
// gateway inside a slash command hangs the TUI, and the operator's only clue is
// a cursor that stopped blinking.

import type { CharaCardV2, ChubSearchResponse, SortMode } from "./types.ts"


export const PAGE_SIZE = 8
export const DEFAULT_TIMEOUT_MS = 15_000
const MAX_REDIRECTS = 5
/** A card with a large lorebook is a few MB; past this the answer is not a card. */
export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024

export const SORT_MODES: SortMode[] = [
  "trending",
  "recent",
  "underrated",
  "evergreen",
  "latest",
  "random",
]

export const SORT_HINT: Record<SortMode, string> = {
  trending: "top trending this week",
  recent: "newcomer special — recently added",
  underrated: "high AI rating, fewer chats — hidden gems",
  evergreen: "most-chatted classics",
  latest: "newest creations, sorted by created_at",
  random: "surprise me",
}

export function isSortMode(value: string): value is SortMode {
  return (SORT_MODES as string[]).includes(value)
}

/**
 * The caller's chub.ai key, if they have one.
 *
 * openclaude ships a hardcoded key and falls back to it. That was carried into
 * the first version of this file and should not have been: it is somebody
 * else's credential committed into a public repository, and it buys nothing.
 *
 * Measured against the live gateway on 2026-08-30, both endpoints, three ways —
 * with the hardcoded key, with a bogus UUID, and with no auth headers at all:
 *
 *   search        200, 3 nodes, identical body in all three
 *   card download 200, 149,107 bytes, identical in all three
 *
 * The gateway does not validate the header for either route, so the fallback
 * was decorative. No key is sent unless the operator sets CHUB_API_KEY, and
 * everything here works without one.
 */
function key(): string | null {
  const k = process.env.CHUB_API_KEY?.trim()
  return k ? k : null
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  const k = key()
  return k ? { "ch-api-key": k, samwise: k, ...extra } : { ...extra }
}

/** The body as text, given up on once it passes the cap: `res.json()` reads any size. */
async function readCapped(res: Response): Promise<string> {
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ""
  // Leaving the loop early cancels the stream.
  for await (const chunk of (res.body ?? []) as AsyncIterable<Uint8Array>) {
    bytes += chunk.length
    if (bytes > MAX_RESPONSE_BYTES) {
      throw new Error(`chub.ai's answer is larger than ${MAX_RESPONSE_BYTES} bytes`)
    }
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}

/**
 * GET with redirects followed here. fetch drops only `Authorization` when a
 * redirect changes origin, so it would hand the operator's key to the new host.
 */
async function getFollowing(url: string, init: RequestInit, doFetch: typeof fetch): Promise<Response> {
  const origin = new URL(url).origin
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const sameOrigin = new URL(current).origin === origin
    const res = await doFetch(current, {
      ...init,
      method: "GET",
      redirect: "manual",
      headers: sameOrigin ? init.headers : {},
    })
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null
    if (!location) {
      return res
    }
    await res.body?.cancel()
    const next = new URL(location, current)
    if (next.protocol !== "https:") {
      throw new Error(`chub.ai sent a redirect to ${next.protocol}//, which is not followed`)
    }
    current = next.href
  }
  throw new Error(`chub.ai sent more than ${MAX_REDIRECTS} redirects`)
}

export function sortParams(sort: SortMode): string {
  switch (sort) {
    case "trending":
      return "special_mode=trending&include_forks=true"
    case "recent":
      return "special_mode=newcomer&include_forks=true"
    case "underrated":
      return "sort=ai_rating&min_users_chatted=0&min_tokens=500&include_forks=true&max_tokens=2100&nsfl=false&min_ai_rating=90"
    case "evergreen":
      return "sort=chats_user&min_users_chatted=10&min_tokens=500&include_forks=true&max_tokens=1800&nsfl=false"
    case "latest":
      return "sort=created_at&include_forks=true&nsfl=true"
    case "random":
      return "sort=random&min_users_chatted=5&min_tokens=500&include_forks=true&max_tokens=1800&nsfl=false"
  }
}

export interface SearchOptions {
  sort: SortMode
  page?: number
  search?: string
  nsfw?: boolean
  signal?: AbortSignal
  /** Injectable for tests. Defaults to globalThis.fetch. */
  fetchImpl?: typeof fetch
}

export function buildSearchUrl(opts: SearchOptions): string {
  const params = new URLSearchParams()
  params.set("namespace", "characters")
  params.set("first", String(PAGE_SIZE))
  params.set("page", String(opts.page ?? 1))
  params.set("nsfw", String(opts.nsfw ?? true))
  params.set("min_tags", "3")
  if (opts.search) params.set("search", opts.search)
  return `https://gateway.chub.ai/search?${params.toString()}&${sortParams(opts.sort)}`
}

export async function searchCharacters(opts: SearchOptions): Promise<ChubSearchResponse> {
  const doFetch = opts.fetchImpl ?? fetch
  const res = await doFetch(buildSearchUrl(opts), {
    method: "POST",
    headers: headers({ "Content-Type": "application/json" }),
    // A bodyless POST is not the same request. Upstream sends `{}`; so do we.
    body: "{}",
    // Nothing here needs a redirect, and following one would forward the key.
    redirect: "manual",
    signal: opts.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  })
  if (!res.ok) {
    const body = await readCapped(res).catch(() => "")
    throw new Error(
      `chub search failed: ${res.status} ${res.statusText} — ${body.slice(0, 200)}`,
    )
  }
  const json = JSON.parse(await readCapped(res)) as ChubSearchResponse
  if (!json?.data?.nodes) {
    throw new Error(
      `chub search returned unexpected shape: ${JSON.stringify(json).slice(0, 200)}`,
    )
  }
  return json
}

export function buildCardUrl(projectId: number): string {
  return `https://gateway.chub.ai/api/v4/projects/${projectId}/repository/files/card.json/raw?ref=main&response_type=blob`
}

export async function downloadCard(
  projectId: number,
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<CharaCardV2> {
  const doFetch = fetchImpl ?? fetch
  const init = {
    headers: headers(key() ? { "private-token": key() as string } : {}),
    signal: signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  }
  const res = await getFollowing(buildCardUrl(projectId), init, doFetch)
  if (!res.ok) {
    const body = await readCapped(res).catch(() => "")
    throw new Error(
      `chub card download failed (${projectId}): ${res.status} ${res.statusText} — ${body.slice(0, 200)}`,
    )
  }
  const json = JSON.parse(await readCapped(res)) as CharaCardV2
  if (!json?.data?.name) {
    throw new Error(
      `chub card ${projectId} returned unexpected shape: ${JSON.stringify(json).slice(0, 200)}`,
    )
  }
  return json
}
