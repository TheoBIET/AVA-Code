// Remotion's bundler compiles JSX to React.createElement.
// oxlint-disable-next-line no-unused-vars
import React from 'react';
import { Composition, staticFile, Still } from 'remotion';

import {
  BoardPan,
  Card,
  Clip,
  Demo,
  DEMOS,
  demoLength,
  FPS,
  type Marks,
  SCREEN_TOUR_FRAMES,
  ScreenClip,
  ScreenTour,
  Tour,
  TOUR_FRAMES,
} from './compositions';

/** The compositions `render.mjs` turns into the README's and the website's media. */
const isMarks = (value: unknown): value is Marks =>
  typeof value === 'object' && value !== null && 'duration' in value && 'marks' in value;

export function Root() {
  return (
    <>
      <Composition id="tour" component={Tour} durationInFrames={TOUR_FRAMES} fps={FPS} width={1920} height={1200} />
      <Composition
        id="terminal"
        component={Clip}
        durationInFrames={330}
        fps={FPS}
        width={1600}
        height={1000}
        defaultProps={{ src: 'clips/terminal.mp4', frames: 330, startFrom: 20 }}
      />
      <Composition
        id="palette"
        component={Clip}
        durationInFrames={90}
        fps={FPS}
        width={1600}
        height={1000}
        defaultProps={{ src: 'clips/palette.mp4', frames: 90, startFrom: 0 }}
      />
      <Composition
        id="board"
        component={BoardPan}
        durationInFrames={180}
        fps={FPS}
        width={1600}
        height={1000}
        defaultProps={{ frames: 180 }}
      />
      <Composition
        id="screen-tour"
        component={ScreenTour}
        durationInFrames={SCREEN_TOUR_FRAMES}
        fps={FPS}
        width={1440}
        height={900}
      />
      <Composition
        id="screen-agent"
        component={ScreenClip}
        durationInFrames={330}
        fps={FPS}
        width={1440}
        height={900}
        defaultProps={{ src: 'clips/terminal.mp4', frames: 330, startFrom: 20 }}
      />
      <Still id="card" component={Card} width={1200} height={630} />
      {/* The website's end-to-end clips: as long as their recording, from what capture.mjs marked in it. */}
      {Object.keys(DEMOS).map((id) => (
        <Composition
          key={id}
          id={id}
          component={Demo}
          durationInFrames={300}
          fps={FPS}
          width={1680}
          height={1050}
          defaultProps={{ id, recording: { duration: 10, marks: {} } }}
          calculateMetadata={async ({ props }) => {
            const recording: unknown = await fetch(staticFile(`clips/${id}.json`)).then((r) => r.json());
            if (!isMarks(recording)) throw new Error(`clips/${id}.json is not a recording's marks`);
            return { durationInFrames: Math.round(demoLength(recording) * FPS), props: { ...props, recording } };
          }}
        />
      ))}
    </>
  );
}
