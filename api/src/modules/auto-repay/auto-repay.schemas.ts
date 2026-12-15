import { z } from 'zod';

export const autoRepaySchema = z.object({
  enabled: z.boolean(),
});

export type AutoRepayInput = z.infer<typeof autoRepaySchema>;
