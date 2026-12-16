import { BugIcon, type IconProps, LightningIcon, SparkleIcon, TrendUpIcon, WrenchIcon } from '@getnothing/icons';
import type { ComponentType } from 'react';

import { TASK_TYPES, type TaskType } from './types';

/** Each type's icon and colour token. */
const LOOKS: Record<TaskType, { icon: ComponentType<IconProps>; color: string }> = {
  epic: { icon: LightningIcon, color: 'text-series-5' },
  feature: { icon: SparkleIcon, color: 'text-accent' },
  bug: { icon: BugIcon, color: 'text-danger' },
  improvement: { icon: TrendUpIcon, color: 'text-success' },
  chore: { icon: WrenchIcon, color: 'text-muted' },
};

export const typeIcon = (type: TaskType): ComponentType<IconProps> => LOOKS[type].icon;

/** A task's type as a small coloured icon, its name as the tooltip. */
export function TaskTypeIcon({ type, className = 'size-3.5' }: { type: TaskType; className?: string }) {
  const { icon: Icon, color } = LOOKS[type];
  return <Icon title={TASK_TYPES.find((t) => t.id === type)?.label} className={`shrink-0 ${color} ${className}`} />;
}
