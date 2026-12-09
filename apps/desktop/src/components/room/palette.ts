/**
 * The room's colours: muted pastels for flat materials. They are scene colours, not interface ones, so they live here
 * and not in the theme tokens; the selection ring alone takes the theme's accent.
 */
export const PALETTE = {
  island: '#c9ccd6',
  corridor: '#d9dbe3',
  wall: '#eceef3',
  floor: {
    desks: '#d6dcea',
    library: '#e3d8c6',
    lab: '#d3e4df',
    dorm: '#dcd3e6',
    launchpad: '#e9dccd',
  },
  wood: '#c8a37c',
  woodDark: '#9b7a57',
  shelf: '#b99572',
  fabric: '#a9b8d6',
  fabricWarm: '#d6a9a9',
  bench: '#aab7c4',
  glass: '#bfe3ee',
  liquid: '#7ad0b0',
  screen: '#2c3140',
  screenOn: '#8fd4ff',
  plant: '#8fbf9a',
  pot: '#d9b9a0',
  bed: '#c4b5dd',
  blanket: '#9fb4dd',
  rug: '#e6c8d4',
  metal: '#c7cad3',
  rocket: '#f1f1f4',
  rocketAccent: '#e39c8f',
  hazard: '#e6c06c',
  flame: '#f6b26b',
  books: ['#d98f8f', '#8fb0d9', '#d9c78f', '#9fcf9f', '#b79fd9', '#e0a982'],
  lamp: '#ffd9a0',
  nightLight: '#cdb6ff',
} as const;
