// The agents' logos, imported as URLs (the app's bundler, Vite, gives the same type through `vite/client`).
declare module '*.png' {
  const src: string;
  export default src;
}
