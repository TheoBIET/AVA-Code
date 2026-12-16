import { type Project, api } from '@/lib/api';
import { optimistic } from '@/lib/optimistic';
import { sprintsOn } from '@/lib/sprints';

import { Card, Section, ToggleRow } from './SettingsParts';

/**
 * Sprints, a project's choice: off by default, and then nothing of them shows. On, the project gets a Sprint view, a
 * Sprint field on its tasks and a current-sprint filter on its board. Off again, its sprints are kept out of sight.
 */
export function SprintSettings({ project }: { project: Project }) {
  const on = sprintsOn(project);
  return (
    <Section
      title="Sprints"
      detail="Work in sprints: plan tasks into one, follow its burndown and each member’s capacity, and see the velocity over past sprints, in points from the tasks’ sizes."
    >
      <Card>
        <ToggleRow
          label="Use sprints"
          detail={
            on
              ? 'The Sprint view is in the sidebar; tasks have a Sprint field and the board a filter for the current sprint.'
              : 'Off: nothing of sprints shows. Turned off later, the sprints are kept.'
          }
          on={on}
          onChange={(enabled) =>
            void optimistic({
              call: () => api.setSprintsEnabled(project.id, enabled),
              error: enabled ? 'Couldn’t turn sprints on' : 'Couldn’t turn sprints off',
              id: `sprints-enabled:${project.id}`,
            })
          }
        />
      </Card>
    </Section>
  );
}
