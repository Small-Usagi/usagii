declare module '@tailwindcss/browser' {
  const source: string;
  // biome-ignore lint/style/noDefaultExport: matches the package's sole text default export.
  export default source;
}
