/** What the user wrote in a turn: the prompt, and the messages they steered it with while it ran. */
export function withSteers(prompt: string, steers: readonly string[] | undefined): string {
  if (!steers?.length) return prompt;
  return [prompt, ...steers.map((steer) => `[Sent while you were working]: ${steer}`)].join('\n\n');
}
