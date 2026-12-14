export const numberFormat = new Intl.NumberFormat("zh-CN");

export function formatCost(cost) {
  if (cost === null || cost === undefined || !Number.isFinite(cost)) return "—";
  if (cost === 0) return "免费";
  if (cost < 0.0001) return "¥<0.0001";
  if (cost < 1) return `¥${cost.toFixed(4)}`;
  return `¥${cost.toFixed(2)}`;
}

export function formatMoney(cost) {
  if (cost === null || cost === undefined || !Number.isFinite(cost)) return "¥0.00";
  if (cost === 0) return "¥0.00";
  if (cost < 0.0001) return "¥<0.0001";
  if (cost < 1) return `¥${cost.toFixed(4)}`;
  return `¥${cost.toFixed(2)}`;
}

export function formatUnitPrice(inputPrice, outputPrice) {
  const hasIn = inputPrice !== null && inputPrice !== undefined;
  const hasOut = outputPrice !== null && outputPrice !== undefined;
  if (!hasIn && !hasOut) return null;
  const inVal = hasIn ? Number(inputPrice) : 0;
  const outVal = hasOut ? Number(outputPrice) : 0;
  if (inVal === 0 && outVal === 0) return { free: true, label: "免费" };
  return { free: false, label: `入 ¥${inVal} / 出 ¥${outVal} · 1M` };
}
