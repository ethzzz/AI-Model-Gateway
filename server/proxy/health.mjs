export function targetKey(target) {
  return `${target.provider.id ?? target.provider.name}::${target.upstreamModel}`;
}

export function createUpstreamHealth({
  now = Date.now,
  failureThreshold = 2,
  cooldownMs = 30_000,
} = {}) {
  const states = new Map();
  const roundRobinCursors = new Map();

  function expired(entry, current) {
    return entry.cooldownUntil > 0 && entry.cooldownUntil <= current;
  }

  function getActiveCooldown(key, current) {
    const entry = states.get(key);
    if (!entry) return 0;
    if (expired(entry, current)) {
      states.delete(key);
      return 0;
    }
    return entry.cooldownUntil;
  }

  return {
    getStatus(target, current = now()) {
      const entry = states.get(targetKey(target));
      if (!entry || expired(entry, current)) return { failures: 0, cooldownUntil: null };
      return { failures: entry.failures, cooldownUntil: entry.cooldownUntil || null };
    },

    isCooling(target) {
      return getActiveCooldown(targetKey(target), now()) > 0;
    },

    markSuccess(target) {
      states.delete(targetKey(target));
    },

    markFailure(target, { immediate = false } = {}) {
      const key = targetKey(target);
      const current = now();
      const entry = states.get(key) ?? { failures: 0, cooldownUntil: 0 };
      entry.failures += 1;
      if (immediate || entry.failures >= failureThreshold) {
        entry.cooldownUntil = current + cooldownMs;
      }
      states.set(key, entry);
      return entry;
    },

    orderTargets(targets, { strategy = "priority", key = "" } = {}) {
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
      let orderedHealthy = healthy;
      if (strategy === "round_robin" && healthy.length > 1) {
        const cursorKey = key || targets.map(targetKey).join("|");
        const start = (roundRobinCursors.get(cursorKey) ?? 0) % healthy.length;
        roundRobinCursors.set(cursorKey, (start + 1) % healthy.length);
        orderedHealthy = [...healthy.slice(start), ...healthy.slice(0, start)];
      }
      cooling.sort((a, b) => a.until - b.until);
      return [...orderedHealthy, ...cooling.map((item) => item.target)];
    },
  };
}
