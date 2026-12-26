/**
 * The Lua scripts that keep an entry and its tags consistent: Redis runs each one atomically, so a
 * concurrent write never sees a value without its tags, or a tag set missing a member.
 *
 * Layout, under `<host prefix>:<plugin id>:`:
 * - `v:<key>` is a hash: `v` holds the encoded value, `t` the JSON array of its tags. The hash
 *   carries the entry's TTL.
 * - `t:<tag>` is a set of the value keys tagged `tag`. It lives as long as its longest-lived member,
 *   so a tag set never outlives what it indexes by long, and never expires before it.
 *
 * Tags are exact: `invalidateTag` removes only the members that still carry the tag. A member that
 * expired stays in its tag sets until they expire or the tag is invalidated, where it is skipped.
 *
 * The scripts reach tag sets their caller does not list in `KEYS`, which a standalone Redis or
 * Valkey allows but a cluster does not: this backend does not support Redis Cluster.
 *
 * @module
 */

/** KEYS[1] value key. ARGV: tag key prefix, value, TTL in ms (0: none), tags as JSON. */
export const SET = `
local key, tagPrefix, ttl = KEYS[1], ARGV[1], tonumber(ARGV[3])
local previous = redis.call('HGET', key, 't')
if previous then
  for _, tag in ipairs(cjson.decode(previous)) do redis.call('SREM', tagPrefix .. tag, key) end
end
redis.call('DEL', key)
redis.call('HSET', key, 'v', ARGV[2], 't', ARGV[4])
if ttl > 0 then redis.call('PEXPIRE', key, ttl) end
for _, tag in ipairs(cjson.decode(ARGV[4])) do
  local tagKey = tagPrefix .. tag
  local remaining = redis.call('PTTL', tagKey)
  redis.call('SADD', tagKey, key)
  if ttl == 0 then
    redis.call('PERSIST', tagKey)
  elseif remaining == -2 or (remaining >= 0 and remaining < ttl) then
    redis.call('PEXPIRE', tagKey, ttl)
  end
end
return 1
`;

/** KEYS: value keys. ARGV[1] tag key prefix. Returns how many live entries it removed. */
export const DELETE = `
local removed = 0
for _, key in ipairs(KEYS) do
  local tags = redis.call('HGET', key, 't')
  if tags then
    for _, tag in ipairs(cjson.decode(tags)) do redis.call('SREM', ARGV[1] .. tag, key) end
    redis.call('DEL', key)
    removed = removed + 1
  end
end
return removed
`;

/** KEYS[1] tag key. ARGV: the tag, tag key prefix. Returns how many live entries it removed. */
export const DELETE_TAG = `
local removed = 0
for _, key in ipairs(redis.call('SMEMBERS', KEYS[1])) do
  local encoded = redis.call('HGET', key, 't')
  if encoded then
    local tags = cjson.decode(encoded)
    local tagged = false
    for _, tag in ipairs(tags) do
      if tag == ARGV[1] then tagged = true end
    end
    if tagged then
      for _, tag in ipairs(tags) do redis.call('SREM', ARGV[2] .. tag, key) end
      redis.call('DEL', key)
      removed = removed + 1
    end
  end
end
redis.call('DEL', KEYS[1])
return removed
`;
