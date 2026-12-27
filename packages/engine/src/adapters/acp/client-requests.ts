import { z } from 'zod';

/** What a harness may send with its `fs/*` and `terminal/*` requests. */
export const fsReadSchema = z.object({
  sessionId: z.string().optional(),
  path: z.string().min(1),
  line: z.number().int().positive().optional(),
  limit: z.number().int().positive().optional(),
});

export const fsWriteSchema = z.object({
  sessionId: z.string().optional(),
  path: z.string().min(1),
  content: z.string(),
});

export const termCreateSchema = z.looseObject({
  sessionId: z.string().optional(),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  outputByteLimit: z.number().int().positive().optional(),
});

export const termIdSchema = z.object({
  sessionId: z.string().optional(),
  terminalId: z.string().min(1),
});
