export function targetKey(target) {
  return `${target.provider.id ?? target.provider.name}::${target.upstreamModel}`;
}

export function createUpstreamHealth({
  now = Date.now,
  failureThreshold = 2,
  cooldownMs = 30_000,
} = {}) {
  const states = new Map();

  function getActiveCooldown(key, current) {
    const entry = states.get(key);
    if (!entry) return 0;
    if (entry.cooldownUntil > current) return entry.cooldownUntil;
    if (entry.cooldownUntil > 0 && entry.cooldownUntil <= current) {
      // Cooldown expired: allow a half-open probe with reset failure count.
      states.delete(key);
    }
    return 0;
  }

  return {
    isCooling(target) {
      return getActiveCooldown(targetKey(target), now()) > 0;
    },

    markSuccess(target) {
      states.delete(targetKey(target));
    },

    markFailure(target) {
      const key = targetKey(target);
      const current = now();
      const entry = states.get(key) ?? { failures: 0, cooldownUntil: 0 };
      entry.failures += 1;
      if (entry.failures >= failureThreshold) {
        entry.cooldownUntil = current + cooldownMs;
      }
      states.set(key, entry);
      return entry;
    },

    orderTargets(targets) {
      if (targets.length <= 1) return targets;
      const current = now();
      const healthy = [];
      const cooling = [];
      for (const target of targets) {
        const until = getActiveCooldown(targetKey(target), current);
        if (until > 0) {
          cooling.push({ target, until });
        } else {
          healthy.push(target);
        }
      }
      cooling.sort((a, b) => a.until - b.until);
      return [...healthy, ...cooling.map((item) => item.target)];
    },
  };
}
