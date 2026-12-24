/** A tiny MCP server over stdin and stdout, for tests and live checks. */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

if (process.argv.includes('--fail')) {
  console.error(`no database at ${process.env.NOTES_KEY ?? 'nowhere'}`);
  process.exit(1);
}
// Plenty of servers greet before they speak the protocol.
console.log('notes server ready');

const notes = ['buy carrots'];
const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] });
const server = new McpServer({ name: 'notes', version: '1' });
server.registerTool(
  'list_notes',
  { title: 'List notes', annotations: { readOnlyHint: true } },
  async () => text(notes.join('\n')),
);
server.registerTool(
  'add_note',
  { description: 'Add a note', inputSchema: { text: z.string() } },
  async ({ text: note }) => {
    notes.push(note);
    return text(`added ${note}`);
  },
);
server.registerTool(
  'where',
  { description: 'Folder and key', annotations: { readOnlyHint: true } },
  async () => text(`${process.cwd()}|${process.env.NOTES_KEY ?? 'no key'}|${process.pid}`),
);
await server.connect(new StdioServerTransport());
