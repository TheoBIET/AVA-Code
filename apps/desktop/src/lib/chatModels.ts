import type { ChatModel } from './api';

/** The models whose name or id holds every word typed (`halden qwen`, `anthropic/`). */
export function matching(models: ChatModel[], filter: string): ChatModel[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return models;
  return models.filter((m) => {
    const text = `${m.name} ${m.value}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
