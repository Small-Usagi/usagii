declare module '*.md' {
  const text: string;
  // biome-ignore lint/style/noDefaultExport: that is how Bun hands over a text file
  export default text;
}
