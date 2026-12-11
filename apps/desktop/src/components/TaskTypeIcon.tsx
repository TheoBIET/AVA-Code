import { Bug, type LucideIcon, Sparkles, TrendingUp, Wrench, Zap } from 'lucide-react';

import type { TaskType } from '@/lib/api';
import { TASK_TYPES } from '@/lib/tasks';

/** Each type's icon and colour token. */
const LOOKS: Record<TaskType, { icon: LucideIcon; color: string }> = {
  epic: { icon: Zap, color: 'text-series-5' },
  feature: { icon: Sparkles, color: 'text-accent' },
  bug: { icon: Bug, color: 'text-danger' },
  improvement: { icon: TrendingUp, color: 'text-success' },
  chore: { icon: Wrench, color: 'text-muted' },
};

export const typeIcon = (type: TaskType): LucideIcon => LOOKS[type].icon;

/** A task's type as a small coloured icon, its name as the tooltip. */
export function TaskTypeIcon({ type, className = 'size-3.5' }: { type: TaskType; className?: string }) {
  const { icon: Icon, color } = LOOKS[type];
  return (
    <Icon
      aria-label={TASK_TYPES.find((t) => t.id === type)?.label}
      role="img"
      className={`shrink-0 ${color} ${className}`}
    />
  );
}
