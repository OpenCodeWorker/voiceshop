export const PRESENCE_COLORS = [
  '#ff7a59',
  '#ffb44d',
  '#ffe66d',
  '#8be28b',
  '#4dd6c1',
  '#59b8ff',
  '#8a8bff',
  '#c98bff',
  '#ff6bb5',
  '#ff8a8a',
];

export function colorFor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return PRESENCE_COLORS[hash % PRESENCE_COLORS.length];
}
