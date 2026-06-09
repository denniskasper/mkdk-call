import crypto from 'node:crypto';
import type { IceServerConfig } from '../shared/messages';

/**
 * Time-limited TURN credentials (coturn `use-auth-secret` / REST mechanism).
 *
 *   username   = <unix-expiry-timestamp>
 *   credential = base64( HMAC-SHA1( static-auth-secret, username ) )
 *
 * The static secret is shared only between this server and coturn — it is never
 * shipped to the client. Each Peer receives short-lived creds in `joined`.
 *
 * All of this is config-driven: with no TURN env set (e.g. localhost dev), this
 * returns an empty list and calls connect over host/STUN candidates directly.
 */

const TURN_SECRET = process.env.TURN_SECRET ?? '';
const TURN_TTL_SECONDS = Number(process.env.TURN_TTL_SECONDS ?? 3600);

function parseUrlList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const STUN_URLS = parseUrlList(process.env.STUN_URLS);
const TURN_URLS = parseUrlList(process.env.TURN_URLS);

export function createTurnIceServers(now: number = Date.now()): IceServerConfig[] {
  const servers: IceServerConfig[] = [];

  if (STUN_URLS.length > 0) {
    servers.push({ urls: STUN_URLS });
  }

  if (TURN_SECRET && TURN_URLS.length > 0) {
    const expiry = Math.floor(now / 1000) + TURN_TTL_SECONDS;
    const username = String(expiry);
    const credential = crypto.createHmac('sha1', TURN_SECRET).update(username).digest('base64');
    servers.push({ urls: TURN_URLS, username, credential });
  }

  return servers;
}
