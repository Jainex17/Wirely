import { z } from "zod";

import { GROUP_NAME_MAX_CHARS } from "@/lib/canvasArrangement";

/** The rows the arrange_canvas tool accepts. */
export const arrangementRowsSchema = z
  .array(
    z
      .array(
        z.object({
          name: z.string().trim().max(GROUP_NAME_MAX_CHARS).optional(),
          pageIds: z.array(z.string().trim().min(1)).min(1).max(100),
        }),
      )
      .min(1)
      .max(20),
  )
  .min(1)
  .max(20);
