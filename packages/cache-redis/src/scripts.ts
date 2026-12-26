/**
 * The Lua scripts that keep an entry and its tags consistent: Redis runs each one atomically, so a
 * concurrent write never sees a value without its tags, or a tag index missing a member.
 *
 * Layout, under `<host prefix>:<plugin id>:`. Tag indexes moved from plain sets under `t:` to
 * sorted sets under `z:`: a Redis that holds `t:` keys of an earlier build can drop them.
 * - `v:<key>` is a hash: `v` holds the encoded value, `t` the JSON array of its tags. The hash
 *   carries the entry's TTL.
 * - `z:<tag>` is a sorted set of the value keys tagged `tag`, scored by when each one expires, in
 *   milliseconds of the Redis clock (`+inf` without TTL).
 *
 * The indexes rely on Redis never evicting a key on its own (`maxmemory-policy noeviction`): an
 * evicted index loses the entries `invalidateTag` would remove.
 *
 * Every write to a tag drops its members that expired, so the index holds about as many members as
 * there are live entries with the tag, however often they are written. The index expires with its
 * last member (`PEXPIRE AT` its highest score), or never while a member has no TTL. A member that
 * left the index's tag (rewritten after it expired, or evicted by Redis) is dropped when found.
 *
 * Tags are exact: `invalidateTag` removes only the members that still carry the tag. It works in
 * batches, one script each, so a large tag never holds the server for long.
 *
 * The scripts reach tag indexes their caller does not list in `KEYS`, which a standalone Redis or
 * Valkey allows but a cluster does not: this backend does not support Redis Cluster.
 *
 * @module
 */

/** Milliseconds of the Redis clock, the one Redis expires keys by. */
const NOW = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
`;

/**
 * `refresh(tagKey)`: expires the index with its last member, never while one has no TTL. Scores
 * are integers below 2^53: `%.0f` writes them without an exponent.
 */
const REFRESH = `
local function refresh(tagKey)
  local last = redis.call('ZRANGE', tagKey, 0, 0, 'REV', 'WITHSCORES')
  if #last == 0 then return end
  if last[2] == 'inf' then
    redis.call('PERSIST', tagKey)
  else
    redis.call('PEXPIREAT', tagKey, string.format('%.0f', tonumber(last[2])))
  end
end
`;

/** `untag(key, encodedTags, tagPrefix)`: removes `key` from the indexes of its tags. */
const UNTAG = `
local function untag(key, encoded, tagPrefix)
  for _, tag in ipairs(cjson.decode(encoded)) do
    local tagKey = tagPrefix .. tag
    redis.call('ZREM', tagKey, key)
    refresh(tagKey)
  end
end
`;

/** KEYS[1] value key. ARGV: tag key prefix, value, TTL in ms (0: none), tags as JSON. */
export const SET = `${NOW}${REFRESH}${UNTAG}
local key, tagPrefix, ttl = KEYS[1], ARGV[1], tonumber(ARGV[3])
-- Checked before any write: a PEXPIRE that fails after the HSET would leave the value without its
-- TTL, nor in its tag indexes. 2^52 ms keeps every score an exact integer, far past any clock.
if ttl == nil or ttl < 0 or ttl ~= math.floor(ttl) or now + ttl > 4503599627370496 then
  return redis.error_reply('ERR cache TTL out of range')
end
local previous = redis.call('HGET', key, 't')
if previous then untag(key, previous, tagPrefix) end
redis.call('DEL', key)
redis.call('HSET', key, 'v', ARGV[2], 't', ARGV[4])
local score = '+inf'
if ttl > 0 then
  redis.call('PEXPIRE', key, ttl)
  score = string.format('%.0f', now + ttl)
end
for _, tag in ipairs(cjson.decode(ARGV[4])) do
  local tagKey = tagPrefix .. tag
  -- Exclusive: Redis expires a key once the clock is past its time, so a score of now lives.
  redis.call('ZREMRANGEBYSCORE', tagKey, '-inf', '(' .. string.format('%.0f', now))
  redis.call('ZADD', tagKey, score, key)
  refresh(tagKey)
end
return 1
`;

/**
 * KEYS: value keys. ARGV[1] tag key prefix, ARGV[2] (optional) the value a key must still hold to
 * go. Returns how many live entries it removed.
 */
export const DELETE = `${REFRESH}${UNTAG}
local removed = 0
for _, key in ipairs(KEYS) do
  local entry = redis.call('HMGET', key, 'v', 't')
  if entry[2] and (ARGV[2] == nil or entry[1] == ARGV[2]) then
    untag(key, entry[2], ARGV[1])
    redis.call('DEL', key)
    removed = removed + 1
  end
end
return removed
`;

/**
 * KEYS[1] tag index. ARGV: the tag, tag key prefix, batch size. Handles one batch of members and
 * returns `{ entries removed, members handled }`: fewer members than the batch size means the
 * index is done.
 */
export const DELETE_TAG = `${REFRESH}${UNTAG}
local tagKey, wanted, tagPrefix = KEYS[1], ARGV[1], ARGV[2]
local members = redis.call('ZRANGE', tagKey, 0, tonumber(ARGV[3]) - 1)
local removed = 0
for _, key in ipairs(members) do
  local encoded = redis.call('HGET', key, 't')
  local tagged = false
  if encoded then
    for _, tag in ipairs(cjson.decode(encoded)) do
      if tag == wanted then tagged = true end
    end
  end
  if tagged then
    untag(key, encoded, tagPrefix)
    redis.call('DEL', key)
    removed = removed + 1
  else
    redis.call('ZREM', tagKey, key)
  end
end
refresh(tagKey)
return { removed, #members }
`;
