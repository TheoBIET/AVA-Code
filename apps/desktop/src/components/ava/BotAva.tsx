import { BotAvaContext } from '@ava/ui/BotAvatar.tsx';
import type { AvaActivity } from '@ava/ui/types.ts';
import type { ReactNode } from 'react';

import { type AvaState, lookOfBot } from '@/lib/avaState';

import { AvaPet } from './AvaPet';

/** What an agent's mark says it does, as its AVA shows it. */
const STATES: Record<AvaActivity, AvaState> = {
  working: 'coding',
  waiting: 'waiting',
  done: 'celebrating',
  stopped: 'failed',
  idle: 'idle',
};

/**
 * Every bot's mark in the app shows its AVA (`BotAvatar` asks for it here): still when small, the animated rig once
 * there is room. A bot without an AVA of its own gets the one its id gives it.
 */
export function BotAvaProvider({ children }: { children: ReactNode }) {
  return (
    <BotAvaContext
      value={(bot, size, activity) => (
        <AvaPet look={lookOfBot(bot, bot.id)} state={STATES[activity]} size={Math.round(size * 0.96)} />
      )}
    >
      {children}
    </BotAvaContext>
  );
}
