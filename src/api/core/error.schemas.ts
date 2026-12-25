import { z } from 'zod';

export const DataMessageErrorSchema = z.object({ data: z.object({ message: z.string().min(1) }) }).strict();

export const MessageErrorSchema = z.object({ message: z.string().min(1) }).strict();

export const ValidationErrorSchema = z
  .object({
    message: z.string().min(1),
    errors: z.record(z.string(), z.array(z.string().min(1)).min(1)),
  })
  .strict();

export const AuthMessages = {
  timestamp: 'The request timestamp is invalid or expired. Please double-check and try again.',
  token: 'The provided API token is invalid. Please double-check and try again.',
  jsonOnly: 'Only JSON requests are allowed.',
} as const;
