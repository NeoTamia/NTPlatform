/**
 * Who sends a request, by network address: what Better Auth's rate limiter counts per client.
 *
 * Better Auth only reads addresses from headers, never from the socket. The backend therefore
 * resolves the address itself, from the socket and the proxies the host trusts, and hands Better
 * Auth that one value in a header of its own, which it removes from every incoming request first.
 *
 * @module
 */
import { BlockList, isIP } from "node:net";

/** Header in which the backend hands Better Auth the client's address. A client never sets it. */
export const CLIENT_ADDRESS_HEADER = "x-ntplatform-client-address";

/**
 * How the host sees its clients. `none`: clients reach the API directly, so the socket's peer is
 * the client. Otherwise the addresses or CIDR ranges of the reverse proxies in front of the API:
 * their forwarding header is read from the right, and the first hop that is not one of them is the
 * client (a client can write any hop on the left, never the one a trusted proxy appends).
 */
export type TrustedProxies = "none" | readonly string[];

export interface ClientAddressOptions {
  readonly trustedProxies: TrustedProxies;
  /** Header the trusted proxies set. Defaults to `x-forwarded-for`. */
  readonly header?: string;
}

/** `::ffff:192.0.2.1` is `192.0.2.1`: one client, one counter. */
const normalized = (address: string): string => {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  return (mapped ?? address).toLowerCase();
};

/**
 * Parses the trusted proxies once.
 *
 * @throws Error naming the first entry that is neither an IP address nor a CIDR range.
 */
export function trustedProxyList(proxies: readonly string[]): BlockList {
  const list = new BlockList();
  for (const entry of proxies) {
    const [address = "", prefix, ...rest] = entry.trim().split("/");
    const family = isIP(address);
    const bits = prefix === undefined ? (family === 6 ? 128 : 32) : Number(prefix);
    const max = family === 6 ? 128 : 32;
    if (family === 0 || rest.length > 0 || !Number.isInteger(bits) || bits < 0 || bits > max || prefix === "") {
      throw new Error(`Invalid trusted proxy "${entry}": use an IP address or a CIDR range`);
    }
    list.addSubnet(address, bits, family === 6 ? "ipv6" : "ipv4");
  }
  return list;
}

const trusts = (list: BlockList, address: string): boolean => {
  const family = isIP(address);
  return family !== 0 && list.check(address, family === 6 ? "ipv6" : "ipv4");
};

/**
 * The client's address, or `undefined` when it cannot be known: no socket address (a request
 * that did not come through a listener), or a forwarding chain that is not made of addresses.
 */
export function resolveClientAddress(
  request: Request,
  socketAddress: string | undefined,
  options: ClientAddressOptions,
  proxies: BlockList | undefined
): string | undefined {
  if (socketAddress === undefined || isIP(normalized(socketAddress)) === 0) return undefined;
  const peer = normalized(socketAddress);
  if (options.trustedProxies === "none" || proxies === undefined) return peer;
  const forwarded = (request.headers.get(options.header ?? "x-forwarded-for") ?? "")
    .split(",")
    .map(hop => hop.trim())
    .filter(hop => hop !== "");
  // Read from the right: each trusted proxy appended the peer it saw.
  const hops = [...forwarded.map(normalized), peer];
  for (let index = hops.length - 1; index >= 0; index--) {
    const hop = hops[index] ?? "";
    if (isIP(hop) === 0) return undefined;
    if (!trusts(proxies, hop)) return hop;
  }
  // Every hop is a trusted proxy (a health check, a proxy's own request): the rightmost one, the
  // socket's peer, is the only one nobody upstream could have written.
  return peer;
}
